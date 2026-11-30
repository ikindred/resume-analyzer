import type { Pool } from "pg";
import { getPool } from "@/lib/db";

/**
 * `inputTokens` is the TOTAL prompt size as reported by the provider: it already
 * includes cache reads and cache writes (verified for @langchain/anthropic and
 * @langchain/openai `usage_metadata`).
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelPrice {
  inputPerMtok: number;
  outputPerMtok: number;
  /** null → cache reads are billed as normal input. */
  cachedInputPerMtok: number | null;
  /** null → cache writes are billed as normal input. */
  cacheWritePerMtok: number | null;
}

const TOKENS_PER_MTOK = 1_000_000;

/** USD cost of one call, rounded to 6 decimals (the `cost_usd` scale). */
export function computeCostUsd(usage: TokenUsage, price: ModelPrice): number {
  const read = Math.min(usage.cacheReadTokens, usage.inputTokens);
  const write = Math.min(usage.cacheWriteTokens, usage.inputTokens - read);
  const fresh = usage.inputTokens - read - write;
  const usd =
    (fresh * price.inputPerMtok +
      read * (price.cachedInputPerMtok ?? price.inputPerMtok) +
      write * (price.cacheWritePerMtok ?? price.inputPerMtok) +
      usage.outputTokens * price.outputPerMtok) /
    TOKENS_PER_MTOK;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

interface PriceRow {
  input_per_mtok_usd: string | number;
  output_per_mtok_usd: string | number;
  cached_input_per_mtok_usd: string | number | null;
  cache_write_per_mtok_usd: string | number | null;
}

export function rowToPrice(row: PriceRow): ModelPrice {
  const opt = (v: string | number | null): number | null => (v === null ? null : Number(v));
  return {
    inputPerMtok: Number(row.input_per_mtok_usd),
    outputPerMtok: Number(row.output_per_mtok_usd),
    cachedInputPerMtok: opt(row.cached_input_per_mtok_usd),
    cacheWritePerMtok: opt(row.cache_write_per_mtok_usd),
  };
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const priceCache = new Map<string, { price: ModelPrice | null; at: number }>();

export function clearPriceCache(): void {
  priceCache.clear();
}

/** Latest `model_pricing` row with `effective_from <= today`; null when none. */
export async function getPrice(
  model: string,
  pool: Pool = getPool(),
): Promise<ModelPrice | null> {
  const hit = priceCache.get(model);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.price;

  const res = await pool.query<PriceRow>(
    `SELECT input_per_mtok_usd, output_per_mtok_usd, cached_input_per_mtok_usd, cache_write_per_mtok_usd
       FROM model_pricing
      WHERE model = $1 AND effective_from <= CURRENT_DATE
      ORDER BY effective_from DESC
      LIMIT 1`,
    [model],
  );
  const price = res.rows[0] ? rowToPrice(res.rows[0]) : null;
  priceCache.set(model, { price, at: Date.now() });
  return price;
}
