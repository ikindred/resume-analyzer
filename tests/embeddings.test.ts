import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import {
  embedTexts,
  EmbeddingDimensionError,
  getEmbeddingConfig,
  getEmbeddings,
  MAX_EMBED_BATCH,
  type EmbeddingBackend,
} from "@/lib/llm/embeddings";
import { LlmConfigError } from "@/lib/llm/errors";
import { clearPriceCache } from "@/lib/llm/pricing";

const PRICE_ROW = {
  input_per_mtok_usd: "0.0200",
  output_per_mtok_usd: "0.0000",
  cached_input_per_mtok_usd: null,
  cache_write_per_mtok_usd: null,
};

const usageRows = () =>
  query.mock.calls.filter((c) => String(c[0]).includes("INSERT INTO llm_usage")).map((c) => c[1] as unknown[]);

/** Vector i is [i, 0, 0] so order is checkable; 10 tokens per input. */
function fakeBackend(over: Partial<EmbeddingBackend> = {}): EmbeddingBackend & { sizes: number[] } {
  const sizes: number[] = [];
  return {
    provider: "openai",
    model: "text-embedding-3-small",
    dim: 3,
    sizes,
    async embedBatch(texts) {
      sizes.push(texts.length);
      return { vectors: texts.map((t) => [Number(t.slice(1)), 0, 0]), tokens: texts.length * 10 };
    },
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  clearPriceCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  query.mockImplementation(async (sql: string) =>
    String(sql).includes("FROM model_pricing") ? { rows: [PRICE_ROW] } : { rows: [] },
  );
});

afterEach(() => vi.restoreAllMocks());

describe("getEmbeddingConfig", () => {
  it("defaults to OpenAI text-embedding-3-small at 1536 dims", () => {
    expect(getEmbeddingConfig({})).toEqual({ provider: "openai", model: "text-embedding-3-small", dim: 1536 });
  });

  it("defaults Voyage to voyage-3.5 at 1024 dims", () => {
    expect(getEmbeddingConfig({ EMBEDDING_PROVIDER: "voyage" })).toEqual({
      provider: "voyage",
      model: "voyage-3.5",
      dim: 1024,
    });
  });

  it("rejects an unknown provider and a bad dimension", () => {
    expect(() => getEmbeddingConfig({ EMBEDDING_PROVIDER: "cohere" })).toThrow(LlmConfigError);
    expect(() => getEmbeddingConfig({ EMBEDDING_DIM: "abc" })).toThrow(LlmConfigError);
    expect(() => getEmbeddingConfig({ EMBEDDING_DIM: "3000" })).toThrow(LlmConfigError);
  });
});

describe("getEmbeddings", () => {
  it("needs the matching API key", () => {
    expect(() => getEmbeddings({})).toThrow("OPENAI_API_KEY is not configured");
    expect(() => getEmbeddings({ EMBEDDING_PROVIDER: "voyage" })).toThrow("VOYAGE_API_KEY is not configured");
  });

  it("builds an OpenAI backend from env", () => {
    const b = getEmbeddings({ OPENAI_API_KEY: "sk-test" });
    expect(b).toMatchObject({ provider: "openai", model: "text-embedding-3-small", dim: 1536 });
  });

  it("calls Voyage over fetch, orders by index and reads usage.total_tokens", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: [2, 2, 2] },
            { index: 0, embedding: [1, 1, 1] },
          ],
          usage: { total_tokens: 42 },
        }),
      ),
    );
    const b = getEmbeddings(
      { EMBEDDING_PROVIDER: "voyage", VOYAGE_API_KEY: "vk", EMBEDDING_DIM: "3" },
      fetchMock as unknown as typeof fetch,
    );

    const out = await b.embedBatch(["a", "b"]);

    expect(out).toEqual({ vectors: [[1, 1, 1], [2, 2, 2]], tokens: 42 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.voyageai.com/v1/embeddings");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer vk");
    expect(JSON.parse(String(init.body))).toEqual({
      input: ["a", "b"],
      model: "voyage-3.5",
      input_type: "document",
      output_dimension: 3,
    });
  });

  it("surfaces a failed Voyage request", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 429 }));
    const b = getEmbeddings(
      { EMBEDDING_PROVIDER: "voyage", VOYAGE_API_KEY: "vk", EMBEDDING_DIM: "3" },
      fetchMock as unknown as typeof fetch,
    );
    await expect(b.embedBatch(["a"])).rejects.toThrow("status 429");
  });
});

describe("embedTexts", () => {
  it("batches at 96, keeps input order and logs one priced ledger row per batch", async () => {
    const backend = fakeBackend();
    const texts = Array.from({ length: 200 }, (_, i) => `t${i}`);

    const vectors = await embedTexts(texts, { runId: "run-1" }, backend);

    expect(MAX_EMBED_BATCH).toBe(96);
    expect(backend.sizes).toEqual([96, 96, 8]);
    expect(vectors.map((v) => v[0])).toEqual(texts.map((_, i) => i));

    const rows = usageRows();
    expect(rows).toHaveLength(3);
    // [run_id, application_id, operation, provider, model, input, output, cached, cache_write, cost, latency]
    expect(rows[0].slice(0, 9)).toEqual(["run-1", null, "embed", "openai", "text-embedding-3-small", 960, 0, 0, 0]);
    expect(rows[0][9]).toBe(0.000019); // 960 tokens x $0.02 / 1M
    expect(rows[2][5]).toBe(80);
  });

  it("leaves cost NULL when the model has no pricing row", async () => {
    query.mockImplementation(async () => ({ rows: [] }));
    await embedTexts(["t1"], {}, fakeBackend());
    expect(usageRows()[0][9]).toBeNull();
  });

  it("returns [] and logs nothing for no input", async () => {
    expect(await embedTexts([], {}, fakeBackend())).toEqual([]);
    expect(usageRows()).toHaveLength(0);
  });

  it("throws EmbeddingDimensionError instead of returning a wrong-size vector", async () => {
    const backend = fakeBackend({
      embedBatch: async (texts) => ({ vectors: texts.map(() => [1, 2]), tokens: 5 }),
    });
    await expect(embedTexts(["t1"], {}, backend)).rejects.toBeInstanceOf(EmbeddingDimensionError);
    expect(usageRows()).toHaveLength(0);
  });

  it("throws when the backend returns the wrong number of vectors", async () => {
    const backend = fakeBackend({ embedBatch: async () => ({ vectors: [[1, 2, 3]], tokens: 5 }) });
    await expect(embedTexts(["t1", "t2"], {}, backend)).rejects.toThrow("1 vectors for 2 inputs");
  });

  it("does not fail the embedding when the ledger insert fails", async () => {
    query.mockImplementation(async (sql: string) => {
      if (String(sql).includes("INSERT INTO llm_usage")) throw new Error("ledger down");
      return { rows: [PRICE_ROW] };
    });
    await expect(embedTexts(["t1"], {}, fakeBackend())).resolves.toEqual([[1, 0, 0]]);
  });

  it("warns and skips the ledger row when the vendor reports no tokens", async () => {
    const backend = fakeBackend({
      embedBatch: async (texts) => ({ vectors: texts.map(() => [1, 0, 0]), tokens: null }),
    });
    await embedTexts(["t1"], {}, backend);
    expect(usageRows()).toHaveLength(0);
    expect(console.warn).toHaveBeenCalled();
  });
});
