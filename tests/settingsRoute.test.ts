import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));

import { GET as getPricing, POST as postPricing } from "@/app/api/settings/pricing/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/settings/route";
import { getPool } from "@/lib/db";
import { clearSettingsCache } from "@/lib/settings/settings";
import { fakePool, type RowHandler } from "./helpers/fakeDb";

const json = (url: string, method: string, body: unknown): Request =>
  new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const valid = {
  defaultProvider: "anthropic",
  defaultExtractModel: "claude-haiku-5-5",
  defaultJudgeModel: "claude-sonnet-5-5",
  retentionMonths: 12,
  usdToPhp: 58,
};

const usePool = (handler?: RowHandler) => {
  const fake = fakePool(handler);
  vi.mocked(getPool).mockReturnValue(fake.pool);
  return fake;
};

beforeEach(() => {
  vi.resetAllMocks();
  clearSettingsCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("PUT /api/settings", () => {
  it("rejects a model that does not belong to the provider before any write", async () => {
    const fake = usePool();
    const res = await putSettings(json("/api/settings", "PUT", { ...valid, defaultProvider: "openai" }));
    expect(res.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("saves in one transaction and returns what the app will use", async () => {
    const fake = usePool((call) =>
      call.text.includes("FROM app_settings")
        ? [
            { key: "default_provider", value: "anthropic" },
            { key: "default_extract_model", value: "claude-haiku-5-5" },
            { key: "default_judge_model", value: "claude-sonnet-5-5" },
            { key: "retention_months", value: 12 },
            { key: "usd_to_php", value: 58 },
          ]
        : [],
    );
    const res = await putSettings(json("/api/settings", "PUT", valid));
    expect(res.status).toBe(200);
    expect(fake.statements()[0]).toBe("BEGIN");
    expect(fake.statements()).toContain("COMMIT");
    const body = (await res.json()) as { settings: { judgeModel: string; usdToPhp: number } };
    expect(body.settings).toMatchObject({ judgeModel: "claude-sonnet-5-5", usdToPhp: 58 });
  });

  it("says to run the migration when app_settings does not exist yet", async () => {
    usePool((call) => {
      if (call.text.includes("INSERT INTO app_settings")) {
        throw Object.assign(new Error('relation "app_settings" does not exist'), { code: "42P01" });
      }
      return [];
    });
    const res = await putSettings(json("/api/settings", "PUT", valid));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain("npm run migrate");
  });
});

describe("GET /api/settings", () => {
  it("falls back to the built-in defaults with an empty table", async () => {
    usePool();
    const res = await getSettings();
    expect(res.status).toBe(200);
  });
});

describe("/api/settings/pricing", () => {
  const price = { model: "claude-sonnet-5-5", effectiveFrom: "2999-01-01", inputPerMtokUsd: 3, outputPerMtokUsd: 15 };

  it("inserts a new dated row and returns the table", async () => {
    const fake = usePool((call) => (call.text.includes("INSERT INTO model_pricing") ? [{ model: price.model }] : []));
    const res = await postPricing(json("/api/settings/pricing", "POST", price));
    expect(res.status).toBe(201);
    expect(fake.calls[0].text).toContain("INSERT INTO model_pricing");
    expect(fake.calls.some((c) => /UPDATE\s+model_pricing/.test(c.text))).toBe(false);
  });

  it("400s on a model outside the allowlist and on a malformed body", async () => {
    usePool();
    expect((await postPricing(json("/api/settings/pricing", "POST", { ...price, model: "made-up" }))).status).toBe(400);
    expect((await postPricing(json("/api/settings/pricing", "POST", { model: "x" }))).status).toBe(400);
  });

  it("409s when that model and date already has a price", async () => {
    usePool(() => []);
    expect((await postPricing(json("/api/settings/pricing", "POST", price))).status).toBe(409);
  });

  it("lists prices", async () => {
    usePool(() => [
      {
        model: "gpt-4o", effective_from: "2026-11-29", input_per_mtok_usd: "2.5", output_per_mtok_usd: "10",
        cached_input_per_mtok_usd: null, cache_write_per_mtok_usd: null,
      },
    ]);
    const res = await getPricing();
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(1);
  });
});
