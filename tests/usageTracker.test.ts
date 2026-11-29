import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import { clearPriceCache } from "@/lib/llm/pricing";
import { toTokenUsage, UsageTracker } from "@/lib/llm/usageTracker";

type EndResult = Parameters<UsageTracker["handleLLMEnd"]>[0];

const llmResult = (usage?: unknown): EndResult =>
  ({ generations: [[{ text: "", message: usage ? { usage_metadata: usage } : {} }]] }) as unknown as EndResult;

const SONNET_ROW = {
  input_per_mtok_usd: "2.0000",
  output_per_mtok_usd: "10.0000",
  cached_input_per_mtok_usd: "0.1000",
  cache_write_per_mtok_usd: "2.5000",
};

const insertCall = () =>
  query.mock.calls.find((c) => String(c[0]).includes("INSERT INTO llm_usage"));

const tracker = (model: string, extra: object = {}) =>
  new UsageTracker({ operation: "judge", provider: "anthropic", model, ...extra });

beforeEach(() => {
  vi.resetAllMocks();
  clearPriceCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  query.mockImplementation(async (sql: string) =>
    String(sql).includes("FROM model_pricing") ? { rows: [SONNET_ROW] } : { rows: [] },
  );
});

afterEach(() => vi.restoreAllMocks());

describe("UsageTracker.handleLLMEnd", () => {
  it("writes one llm_usage row with tokens, cache split, cost and latency", async () => {
    const t = tracker("claude-sonnet-5-5", { runId: "run-1", applicationId: "app-1" });
    await t.handleChatModelStart({}, [], "r1");
    await t.handleLLMEnd(
      llmResult({
        input_tokens: 10_000,
        output_tokens: 1000,
        input_token_details: { cache_read: 6000, cache_creation: 2000 },
      }),
      "r1",
    );

    const params = insertCall()?.[1] as unknown[];
    expect(params.slice(0, 10)).toEqual([
      "run-1",
      "app-1",
      "judge",
      "anthropic",
      "claude-sonnet-5-5",
      10_000,
      1000,
      6000,
      2000,
      0.0196,
    ]);
    expect(typeof params[10]).toBe("number");
  });

  it("leaves cost NULL and warns when the model has no pricing row", async () => {
    query.mockImplementation(async (sql: string) =>
      String(sql).includes("FROM model_pricing") ? { rows: [] } : { rows: [] },
    );
    await tracker("unpriced-model").handleLLMEnd(
      llmResult({ input_tokens: 5, output_tokens: 5 }),
      "r2",
    );
    const params = insertCall()?.[1] as unknown[];
    expect(params[9]).toBeNull();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("no model_pricing row"));
  });

  it("never throws when the ledger insert fails", async () => {
    query.mockImplementation(async (sql: string) => {
      if (String(sql).includes("FROM model_pricing")) return { rows: [SONNET_ROW] };
      throw new Error("db down");
    });
    await expect(
      tracker("claude-sonnet-5-5").handleLLMEnd(llmResult({ input_tokens: 1, output_tokens: 1 }), "r3"),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith("[llm-usage] failed to record usage", expect.any(Error));
  });

  it("skips the insert when the provider reports no usage", async () => {
    await tracker("claude-sonnet-5-5").handleLLMEnd(llmResult(), "r4");
    expect(insertCall()).toBeUndefined();
  });

  it("falls back to OpenAI-style llmOutput.tokenUsage", async () => {
    const legacy = {
      generations: [[{ text: "" }]],
      llmOutput: { tokenUsage: { promptTokens: 40, completionTokens: 8 } },
    } as unknown as EndResult;
    await tracker("claude-sonnet-5-5").handleLLMEnd(legacy, "r5");
    const params = insertCall()?.[1] as unknown[];
    expect(params.slice(5, 9)).toEqual([40, 8, 0, 0]);
  });
});

describe("toTokenUsage", () => {
  it("maps usage_metadata and defaults missing cache details to 0", () => {
    expect(toTokenUsage({ input_tokens: 7, output_tokens: 3 })).toEqual({
      inputTokens: 7,
      outputTokens: 3,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(toTokenUsage(undefined)).toBeNull();
  });
});
