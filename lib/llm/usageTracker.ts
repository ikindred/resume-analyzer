import { BaseCallbackHandler } from "@langchain/core/callbacks/base";
import type { LLMResult } from "@langchain/core/outputs";
import { getPool } from "@/lib/db";
import { computeCostUsd, getPrice, type TokenUsage } from "@/lib/llm/pricing";
import type { ProviderId } from "@/lib/llm/providers";

export type LlmOperation =
  | "extract"
  | "judge"
  | "summary"
  | "questions"
  | "criteria"
  | "embed"
  | "ocr"
  | "name_vision";

export interface UsageContext {
  operation: LlmOperation;
  /** Chat providers, plus embedding-only vendors that are not in the chat allowlist. */
  provider: ProviderId | "voyage";
  model: string;
  runId?: string;
  applicationId?: string;
}

/** Structural subset of LangChain's `UsageMetadata`. */
export interface UsageMetadataLike {
  input_tokens?: number;
  output_tokens?: number;
  input_token_details?: { cache_read?: number; cache_creation?: number };
}

export function toTokenUsage(meta: UsageMetadataLike | null | undefined): TokenUsage | null {
  if (!meta) return null;
  return {
    inputTokens: meta.input_tokens ?? 0,
    outputTokens: meta.output_tokens ?? 0,
    cacheReadTokens: meta.input_token_details?.cache_read ?? 0,
    cacheWriteTokens: meta.input_token_details?.cache_creation ?? 0,
  };
}

function usageFromResult(output: LLMResult): TokenUsage | null {
  const message = output.generations?.[0]?.[0] as
    | { message?: { usage_metadata?: UsageMetadataLike } }
    | undefined;
  const fromMessage = toTokenUsage(message?.message?.usage_metadata);
  if (fromMessage) return fromMessage;

  const legacy = output.llmOutput?.tokenUsage as
    | { promptTokens?: number; completionTokens?: number }
    | undefined;
  if (!legacy) return null;
  return {
    inputTokens: legacy.promptTokens ?? 0,
    outputTokens: legacy.completionTokens ?? 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
}

const warnedUnpriced = new Set<string>();

/**
 * One instance per model call. On `handleLLMEnd` it prices the call and inserts a
 * `llm_usage` row. Ledger failures are logged and never break the caller.
 */
export class UsageTracker extends BaseCallbackHandler {
  name = "resumeiq_usage_tracker";
  awaitHandlers = true;
  private startedAt = new Map<string, number>();

  constructor(private readonly context: UsageContext) {
    super();
  }

  async handleChatModelStart(_llm: unknown, _messages: unknown, runId: string): Promise<void> {
    this.startedAt.set(runId, Date.now());
  }

  async handleLLMStart(_llm: unknown, _prompts: unknown, runId: string): Promise<void> {
    this.startedAt.set(runId, Date.now());
  }

  async handleLLMEnd(output: LLMResult, runId: string): Promise<void> {
    try {
      const usage = usageFromResult(output);
      if (!usage) {
        console.warn(`[llm-usage] no token usage reported for ${this.context.model}`);
        return;
      }
      const started = this.startedAt.get(runId);
      this.startedAt.delete(runId);
      await recordUsage(this.context, usage, started === undefined ? null : Date.now() - started);
    } catch (err) {
      console.warn("[llm-usage] failed to record usage", err);
    }
  }
}

/**
 * Prices one call and inserts its `llm_usage` row. Shared by the chat callback and by
 * `embedTexts` (embeddings fire no chat callbacks). Never throws: a ledger failure is logged.
 */
export async function recordUsage(
  context: UsageContext,
  usage: TokenUsage,
  latencyMs: number | null,
): Promise<void> {
  try {
    const price = await getPrice(context.model);
    if (!price && !warnedUnpriced.has(context.model)) {
      warnedUnpriced.add(context.model);
      console.warn(`[llm-usage] no model_pricing row for ${context.model}; cost_usd left NULL`);
    }
    const cost = price ? computeCostUsd(usage, price) : null;

    await getPool().query(
      `INSERT INTO llm_usage
         (run_id, application_id, operation, provider, model, input_tokens, output_tokens,
          cached_input_tokens, cache_write_input_tokens, cost_usd, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        context.runId ?? null,
        context.applicationId ?? null,
        context.operation,
        context.provider,
        context.model,
        usage.inputTokens,
        usage.outputTokens,
        usage.cacheReadTokens,
        usage.cacheWriteTokens,
        cost,
        latencyMs,
      ],
    );
  } catch (err) {
    console.warn("[llm-usage] failed to record usage", err);
  }
}
