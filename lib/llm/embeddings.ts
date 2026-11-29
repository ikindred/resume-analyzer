import { OpenAIEmbeddings } from "@langchain/openai";
import { LlmConfigError } from "@/lib/llm/errors";
import { recordUsage, type UsageContext } from "@/lib/llm/usageTracker";

export type EmbeddingProviderId = "openai" | "voyage";

export interface EmbeddingConfig {
  provider: EmbeddingProviderId;
  model: string;
  /** Vector size; must equal the `vector(N)` columns created by migration 005. */
  dim: number;
}

export interface EmbedBatchResult {
  vectors: number[][];
  /** Input tokens billed for the batch; null when the vendor did not report it. */
  tokens: number | null;
}

export interface EmbeddingBackend extends EmbeddingConfig {
  embedBatch(texts: string[]): Promise<EmbedBatchResult>;
}

/** Ledger scope for an embedding call (ingest has neither a run nor an application). */
export type EmbedContext = Pick<UsageContext, "runId" | "applicationId">;

export class EmbeddingDimensionError extends Error {
  constructor(expected: number, actual: number, model: string) {
    super(
      `Embedding model ${model} returned ${actual} dimensions but EMBEDDING_DIM is ${expected}. ` +
        "Fix EMBEDDING_DIM / EMBEDDING_MODEL or migrate the vector columns and run `npm run reindex`.",
    );
    this.name = "EmbeddingDimensionError";
  }
}

export const MAX_EMBED_BATCH = 96;
const MAX_EMBEDDING_DIM = 2000;
const DEFAULT_OPENAI_MODEL = "text-embedding-3-small";
const DEFAULT_VOYAGE_MODEL = "voyage-3.5";
const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";

type Env = Record<string, string | undefined>;

export function getEmbeddingConfig(env: Env = process.env): EmbeddingConfig {
  const rawProvider = (env.EMBEDDING_PROVIDER ?? "").trim() || "openai";
  if (rawProvider !== "openai" && rawProvider !== "voyage") {
    throw new LlmConfigError(`EMBEDDING_PROVIDER must be "openai" or "voyage", got "${rawProvider}"`);
  }
  const provider: EmbeddingProviderId = rawProvider;
  const model =
    (env.EMBEDDING_MODEL ?? "").trim() ||
    (provider === "voyage" ? DEFAULT_VOYAGE_MODEL : DEFAULT_OPENAI_MODEL);

  const rawDim = (env.EMBEDDING_DIM ?? "").trim();
  const dim = rawDim ? Number(rawDim) : provider === "voyage" ? 1024 : 1536;
  if (!Number.isInteger(dim) || dim < 1 || dim > MAX_EMBEDDING_DIM) {
    throw new LlmConfigError(`EMBEDDING_DIM must be an integer between 1 and ${MAX_EMBEDDING_DIM}`);
  }
  return { provider, model, dim };
}

function requireKey(env: Env, name: "OPENAI_API_KEY" | "VOYAGE_API_KEY"): string {
  const key = env[name]?.trim();
  if (!key) throw new LlmConfigError(`${name} is not configured`);
  return key;
}

/** `embeddingWithRetry` is protected in LangChain; expose it to read `usage.prompt_tokens`. */
class UsageOpenAIEmbeddings extends OpenAIEmbeddings {
  async embedWithUsage(texts: string[], dimensions?: number): Promise<EmbedBatchResult> {
    const res = await this.embeddingWithRetry({
      model: this.model,
      input: texts.map((t) => t.replace(/\n/g, " ")),
      ...(dimensions ? { dimensions } : {}),
    });
    const ordered = [...res.data].sort((a, b) => a.index - b.index);
    return {
      vectors: ordered.map((d) => d.embedding),
      tokens: res.usage?.prompt_tokens ?? null,
    };
  }
}

function openAiBackend(config: EmbeddingConfig, env: Env): EmbeddingBackend {
  const client = new UsageOpenAIEmbeddings({
    model: config.model,
    apiKey: requireKey(env, "OPENAI_API_KEY"),
    maxRetries: 2,
  });
  // Only text-embedding-3-* accepts `dimensions`; older models have a fixed size.
  const dimensions = config.model.startsWith("text-embedding-3") ? config.dim : undefined;
  return { ...config, embedBatch: (texts) => client.embedWithUsage(texts, dimensions) };
}

interface VoyageResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
  usage?: { total_tokens?: number };
}

function voyageBackend(config: EmbeddingConfig, env: Env, fetchImpl: typeof fetch): EmbeddingBackend {
  const apiKey = requireKey(env, "VOYAGE_API_KEY");
  return {
    ...config,
    async embedBatch(texts) {
      const res = await fetchImpl(VOYAGE_URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          input: texts,
          model: config.model,
          input_type: "document",
          output_dimension: config.dim,
        }),
      });
      if (!res.ok) throw new Error(`Voyage embeddings request failed with status ${res.status}`);
      const body = (await res.json()) as VoyageResponse;
      const rows = body.data ?? [];
      const ordered = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (ordered.some((r) => !Array.isArray(r.embedding))) {
        throw new Error("Voyage embeddings response had an unexpected shape");
      }
      return {
        vectors: ordered.map((r) => r.embedding as number[]),
        tokens: body.usage?.total_tokens ?? null,
      };
    },
  };
}

/** Deployment-level embedding backend, independent of the chat provider. */
export function getEmbeddings(
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): EmbeddingBackend {
  const config = getEmbeddingConfig(env);
  return config.provider === "voyage"
    ? voyageBackend(config, env, fetchImpl)
    : openAiBackend(config, env);
}

/**
 * Embeds `texts` in order, ≤ 96 per request, and logs one `llm_usage` row per request
 * (embeddings fire no chat callbacks). A vector of the wrong size throws instead of being stored.
 */
export async function embedTexts(
  texts: string[],
  ctx: EmbedContext = {},
  backend: EmbeddingBackend = getEmbeddings(),
): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_EMBED_BATCH) {
    const batch = texts.slice(i, i + MAX_EMBED_BATCH);
    const started = Date.now();
    const { vectors, tokens } = await backend.embedBatch(batch);

    if (vectors.length !== batch.length) {
      throw new Error(`Embedding backend returned ${vectors.length} vectors for ${batch.length} inputs`);
    }
    for (const v of vectors) {
      if (v.length !== backend.dim) throw new EmbeddingDimensionError(backend.dim, v.length, backend.model);
    }

    if (tokens === null) {
      console.warn(`[llm-usage] no token usage reported for ${backend.model}`);
    } else {
      await recordUsage(
        { operation: "embed", provider: backend.provider, model: backend.model, ...ctx },
        { inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        Date.now() - started,
      );
    }
    out.push(...vectors);
  }
  return out;
}
