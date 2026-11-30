import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/pricing", () => ({ clearPriceCache: vi.fn() }));

import { clearPriceCache } from "@/lib/llm/pricing";
import { pricingInputSchema } from "@/lib/schemas/settings";
import { addPricingRow, listPricing } from "@/lib/settings/pricing";
import { fakeDb } from "./helpers/fakeDb";

const input = {
  model: "claude-sonnet-5-5",
  effectiveFrom: "2026-12-01",
  inputPerMtokUsd: 3,
  outputPerMtokUsd: 15,
};
const TODAY = new Date("2026-11-30T10:00:00Z");
const allowedModels = ["claude-sonnet-5-5", "text-embedding-3-small"];

beforeEach(() => vi.clearAllMocks());

describe("addPricingRow", () => {
  it("inserts a NEW dated row, never updates, and clears the price cache", async () => {
    const { db, calls } = fakeDb(() => [{ model: input.model }]);
    const result = await addPricingRow(db, input, { allowedModels, today: TODAY });
    expect(result).toEqual({ ok: true });
    expect(calls[0].text).toContain("INSERT INTO model_pricing");
    expect(calls[0].text).toContain("DO NOTHING");
    expect(calls[0].text).not.toContain("UPDATE");
    expect(calls[0].values.slice(0, 4)).toEqual([input.model, "2026-12-01", 3, 15]);
    expect(clearPriceCache).toHaveBeenCalled();
  });

  it("accepts a row dated today", async () => {
    const { db } = fakeDb(() => [{ model: input.model }]);
    const result = await addPricingRow(db, { ...input, effectiveFrom: "2026-11-30" }, { allowedModels, today: TODAY });
    expect(result.ok).toBe(true);
  });

  it("rejects a past date without touching the database", async () => {
    const { db, calls } = fakeDb();
    const result = await addPricingRow(db, { ...input, effectiveFrom: "2026-11-29" }, { allowedModels, today: TODAY });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("rejects a model outside the allowlist", async () => {
    const { db, calls } = fakeDb();
    const result = await addPricingRow(db, { ...input, model: "made-up-model" }, { allowedModels, today: TODAY });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("returns 409 when that model and date already has a price", async () => {
    const { db } = fakeDb(() => []);
    const result = await addPricingRow(db, input, { allowedModels, today: TODAY });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(clearPriceCache).not.toHaveBeenCalled();
  });
});

describe("listPricing", () => {
  it("maps numeric strings to numbers and keeps nulls", async () => {
    const { db } = fakeDb(() => [
      {
        model: "gpt-4o",
        effective_from: "2026-11-29",
        input_per_mtok_usd: "2.5000",
        output_per_mtok_usd: "10.0000",
        cached_input_per_mtok_usd: null,
        cache_write_per_mtok_usd: null,
      },
    ]);
    expect(await listPricing(db)).toEqual([
      {
        model: "gpt-4o",
        effectiveFrom: "2026-11-29",
        inputPerMtokUsd: 2.5,
        outputPerMtokUsd: 10,
        cachedInputPerMtokUsd: null,
        cacheWritePerMtokUsd: null,
      },
    ]);
  });
});

describe("pricingInputSchema", () => {
  it("rejects a malformed date and a negative price", () => {
    expect(pricingInputSchema.safeParse({ ...input, effectiveFrom: "12/01/2026" }).success).toBe(false);
    expect(pricingInputSchema.safeParse({ ...input, effectiveFrom: "2026-13-40" }).success).toBe(false);
    expect(pricingInputSchema.safeParse({ ...input, inputPerMtokUsd: -1 }).success).toBe(false);
    expect(pricingInputSchema.safeParse(input).success).toBe(true);
  });
});
