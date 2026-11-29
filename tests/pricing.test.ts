import type { Pool } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearPriceCache,
  computeCostUsd,
  getPrice,
  rowToPrice,
  type ModelPrice,
} from "@/lib/llm/pricing";

const usage = (over: Partial<Parameters<typeof computeCostUsd>[0]> = {}) => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...over,
});

const SONNET: ModelPrice = {
  inputPerMtok: 2,
  outputPerMtok: 10,
  cachedInputPerMtok: 0.1,
  cacheWritePerMtok: 2.5,
};
const GPT_MINI: ModelPrice = {
  inputPerMtok: 0.15,
  outputPerMtok: 0.6,
  cachedInputPerMtok: 0.075,
  cacheWritePerMtok: null,
};

describe("computeCostUsd", () => {
  it("prices plain input and output per million tokens", () => {
    const haiku: ModelPrice = {
      inputPerMtok: 0.1,
      outputPerMtok: 0.5,
      cachedInputPerMtok: 0.01,
      cacheWritePerMtok: 0.125,
    };
    expect(computeCostUsd(usage({ inputTokens: 1000, outputTokens: 500 }), haiku)).toBe(0.00035);
  });

  it("splits a total prompt into fresh, cache-read and cache-write tokens", () => {
    // fresh 2000*2 + read 6000*0.1 + write 2000*2.5 + out 1000*10 = 19600 → $0.0196
    const cost = computeCostUsd(
      usage({ inputTokens: 10_000, outputTokens: 1000, cacheReadTokens: 6000, cacheWriteTokens: 2000 }),
      SONNET,
    );
    expect(cost).toBe(0.0196);
  });

  it("bills OpenAI cached tokens at the cached rate", () => {
    // fresh 1000*0.15 + read 1000*0.075 + out 100*0.6 = 285 → $0.000285
    const cost = computeCostUsd(
      usage({ inputTokens: 2000, outputTokens: 100, cacheReadTokens: 1000 }),
      GPT_MINI,
    );
    expect(cost).toBe(0.000285);
  });

  it("bills cache tokens as normal input when the model has no cache rate", () => {
    const noCache: ModelPrice = { ...SONNET, cachedInputPerMtok: null, cacheWritePerMtok: null };
    const cost = computeCostUsd(
      usage({ inputTokens: 1000, cacheReadTokens: 400, cacheWriteTokens: 100 }),
      noCache,
    );
    expect(cost).toBe(0.002);
  });

  it("never lets cache tokens exceed the prompt size", () => {
    const cost = computeCostUsd(usage({ inputTokens: 100, cacheReadTokens: 500 }), SONNET);
    expect(cost).toBe(0.00001);
  });
});

describe("getPrice", () => {
  const row = {
    input_per_mtok_usd: "2.0000",
    output_per_mtok_usd: "10.0000",
    cached_input_per_mtok_usd: "0.1000",
    cache_write_per_mtok_usd: null,
  };
  const poolWith = (rows: unknown[]) => {
    const query = vi.fn().mockResolvedValue({ rows });
    return { pool: { query } as unknown as Pool, query };
  };

  beforeEach(() => clearPriceCache());

  it("converts numeric strings and picks the latest row effective today or earlier", async () => {
    const { pool, query } = poolWith([row]);
    expect(await getPrice("claude-sonnet-5-5", pool)).toEqual({
      inputPerMtok: 2,
      outputPerMtok: 10,
      cachedInputPerMtok: 0.1,
      cacheWritePerMtok: null,
    });
    const sql = String(query.mock.calls[0][0]);
    expect(sql).toContain("effective_from <= CURRENT_DATE");
    expect(sql).toContain("ORDER BY effective_from DESC");
    expect(query.mock.calls[0][1]).toEqual(["claude-sonnet-5-5"]);
  });

  it("caches results, including 'no price', to avoid a query per call", async () => {
    const hit = poolWith([row]);
    await getPrice("m-a", hit.pool);
    await getPrice("m-a", hit.pool);
    expect(hit.query).toHaveBeenCalledTimes(1);

    const miss = poolWith([]);
    expect(await getPrice("m-b", miss.pool)).toBeNull();
    expect(await getPrice("m-b", miss.pool)).toBeNull();
    expect(miss.query).toHaveBeenCalledTimes(1);
  });

  it("maps null cache columns to null", () => {
    expect(rowToPrice({ ...row, cached_input_per_mtok_usd: null }).cachedInputPerMtok).toBeNull();
  });
});
