/**
 * Model pricing table (migration 003 `model_pricing`). Rows are never edited: a price change is a
 * NEW row with a later `effective_from`, and `getPrice` picks the latest row on or before today.
 */
import { getEmbeddingConfig } from "@/lib/llm/embeddings";
import { clearPriceCache } from "@/lib/llm/pricing";
import { PROVIDERS } from "@/lib/llm/providers";
import type { Queryable } from "@/lib/records/db";
import type { PricingInput } from "@/lib/schemas/settings";

/** The embedding model from env, or null when the embedding env is invalid (never throws). */
export function configuredEmbeddingModel(): string | null {
  try {
    return getEmbeddingConfig().model;
  } catch {
    return null;
  }
}

/** Models whose price can be set: the chat allowlist plus the embedding model (it is billed too). */
export function pricedModelIds(embeddingModel: string | null): string[] {
  const chat = Object.values(PROVIDERS).flatMap((p) => p.models.map((m) => m.id as string));
  return embeddingModel ? [...chat, embeddingModel] : chat;
}

export interface PricingRow {
  model: string;
  /** YYYY-MM-DD. */
  effectiveFrom: string;
  inputPerMtokUsd: number;
  outputPerMtokUsd: number;
  cachedInputPerMtokUsd: number | null;
  cacheWritePerMtokUsd: number | null;
}

interface PricingDbRow {
  model: string;
  effective_from: string;
  input_per_mtok_usd: string;
  output_per_mtok_usd: string;
  cached_input_per_mtok_usd: string | null;
  cache_write_per_mtok_usd: string | null;
}

const optionalNumber = (value: string | null): number | null =>
  value === null ? null : Number(value);

export async function listPricing(db: Queryable): Promise<PricingRow[]> {
  const res = await db.query<PricingDbRow>(
    `SELECT model, effective_from::text AS effective_from, input_per_mtok_usd,
            output_per_mtok_usd, cached_input_per_mtok_usd, cache_write_per_mtok_usd
       FROM model_pricing
      ORDER BY model, effective_from DESC`,
  );
  return res.rows.map((r) => ({
    model: r.model,
    effectiveFrom: r.effective_from,
    inputPerMtokUsd: Number(r.input_per_mtok_usd),
    outputPerMtokUsd: Number(r.output_per_mtok_usd),
    cachedInputPerMtokUsd: optionalNumber(r.cached_input_per_mtok_usd),
    cacheWritePerMtokUsd: optionalNumber(r.cache_write_per_mtok_usd),
  }));
}

export interface PricingView extends PricingRow {
  /** The row `getPrice` uses today: the latest one per model that is not dated in the future. */
  current: boolean;
}

/** `rows` sorted by model then date descending (as `listPricing` returns them); `today` is YYYY-MM-DD. */
export function markCurrent(rows: ReadonlyArray<PricingRow>, today: string): PricingView[] {
  const seen = new Set<string>();
  return rows.map((row) => {
    const isCurrent = row.effectiveFrom <= today && !seen.has(row.model);
    if (isCurrent) seen.add(row.model);
    return { ...row, current: isCurrent };
  });
}

export type AddPricingResult = { ok: true } | { ok: false; status: 400 | 409; error: string };

export interface AddPricingOptions {
  /** Model ids that may be priced (chat allowlist plus the embedding model). */
  allowedModels: ReadonlyArray<string>;
  today?: Date;
}

export async function addPricingRow(
  db: Queryable,
  input: PricingInput,
  options: AddPricingOptions,
): Promise<AddPricingResult> {
  if (options.allowedModels.indexOf(input.model) === -1) {
    return { ok: false, status: 400, error: `Unknown model "${input.model}".` };
  }
  const today = (options.today ?? new Date()).toISOString().slice(0, 10);
  if (input.effectiveFrom < today) {
    return {
      ok: false,
      status: 400,
      error: "The effective date can't be in the past. Add a new row dated today or later.",
    };
  }

  const res = await db.query<{ model: string }>(
    `INSERT INTO model_pricing
       (model, effective_from, input_per_mtok_usd, output_per_mtok_usd,
        cached_input_per_mtok_usd, cache_write_per_mtok_usd)
     VALUES ($1, $2::date, $3, $4, $5, $6)
     ON CONFLICT (model, effective_from) DO NOTHING
     RETURNING model`,
    [
      input.model,
      input.effectiveFrom,
      input.inputPerMtokUsd,
      input.outputPerMtokUsd,
      input.cachedInputPerMtokUsd ?? null,
      input.cacheWritePerMtokUsd ?? null,
    ],
  );
  if (res.rows.length === 0) {
    return {
      ok: false,
      status: 409,
      error: "A price for this model and date already exists. Use a later date.",
    };
  }
  clearPriceCache();
  return { ok: true };
}
