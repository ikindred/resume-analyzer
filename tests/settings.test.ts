import { afterEach, describe, expect, it, vi } from "vitest";
import type { Queryable } from "@/lib/records/db";
import { settingsInputSchema } from "@/lib/schemas/settings";
import {
  clearSettingsCache,
  getEffectiveSettings,
  getStoredSettings,
  loadEffectiveEnv,
  overlayEnv,
  parseUsdToPhp,
  resolveEffective,
  saveSettings,
} from "@/lib/settings/settings";
import { fakeDb } from "./helpers/fakeDb";

const valid = {
  defaultProvider: "anthropic",
  defaultExtractModel: "claude-haiku-5-5",
  defaultJudgeModel: "claude-sonnet-5-5",
  retentionMonths: 12,
  usdToPhp: 58.5,
} as const;

afterEach(() => {
  clearSettingsCache();
  vi.restoreAllMocks();
});

describe("settingsInputSchema", () => {
  it("accepts a coherent form and a null PHP rate", () => {
    expect(settingsInputSchema.safeParse(valid).success).toBe(true);
    expect(settingsInputSchema.safeParse({ ...valid, usdToPhp: null }).success).toBe(true);
  });

  it("rejects a model that does not belong to the chosen provider", () => {
    const result = settingsInputSchema.safeParse({ ...valid, defaultProvider: "openai" });
    expect(result.success).toBe(false);
  });

  it("rejects out-of-range retention, a non-positive rate and unknown keys", () => {
    expect(settingsInputSchema.safeParse({ ...valid, retentionMonths: 0 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...valid, retentionMonths: 121 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...valid, usdToPhp: 0 }).success).toBe(false);
    expect(settingsInputSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
});

describe("getStoredSettings", () => {
  it("reads valid rows and ignores invalid ones", async () => {
    const { db } = fakeDb(() => [
      { key: "default_provider", value: "bogus" },
      { key: "default_judge_model", value: "gpt-4o" },
      { key: "retention_months", value: 200 },
      { key: "usd_to_php", value: 58 },
    ]);
    expect(await getStoredSettings(db)).toEqual({
      defaultProvider: undefined,
      defaultExtractModel: undefined,
      defaultJudgeModel: "gpt-4o",
      retentionMonths: undefined,
      usdToPhp: 58,
    });
  });
});

describe("saveSettings", () => {
  it("upserts the four keys plus the rate", async () => {
    const { db, calls } = fakeDb();
    await saveSettings(db, valid);
    expect(calls).toHaveLength(5);
    expect(calls.map((c) => c.values[0])).toEqual([
      "default_provider",
      "default_extract_model",
      "default_judge_model",
      "retention_months",
      "usd_to_php",
    ]);
    expect(calls[3].values[1]).toBe("12");
  });

  it("deletes the rate when it is cleared", async () => {
    const { db, calls } = fakeDb();
    await saveSettings(db, { ...valid, usdToPhp: null });
    expect(calls[4].text).toContain("DELETE FROM app_settings");
  });
});

describe("overlayEnv", () => {
  it("lets stored values win over env and leaves the rest alone", () => {
    const env = overlayEnv(
      { defaultProvider: "openai", retentionMonths: 6 },
      { DEFAULT_PROVIDER: "anthropic", USD_TO_PHP: "57", RETENTION_MONTHS: "24" },
    );
    expect(env.DEFAULT_PROVIDER).toBe("openai");
    expect(env.RETENTION_MONTHS).toBe("6");
    expect(env.USD_TO_PHP).toBe("57");
  });
});

describe("resolveEffective", () => {
  it("follows env and parses the PHP rate", () => {
    expect(
      resolveEffective({
        DEFAULT_PROVIDER: "anthropic",
        DEFAULT_EXTRACT_MODEL: "claude-haiku-5-5",
        DEFAULT_JUDGE_MODEL: "claude-sonnet-5-5",
        RETENTION_MONTHS: "6",
        USD_TO_PHP: "58.5",
      }),
    ).toEqual({
      provider: "anthropic",
      extractModel: "claude-haiku-5-5",
      judgeModel: "claude-sonnet-5-5",
      retentionMonths: 6,
      usdToPhp: 58.5,
    });
  });

  it("falls back to the built-in defaults when env is invalid, and has no rate by default", () => {
    const effective = resolveEffective({ DEFAULT_PROVIDER: "bogus" });
    expect(effective.provider).toBe("openai");
    expect(effective.judgeModel).toBe("gpt-4o-mini");
    expect(effective.usdToPhp).toBeNull();
    expect(parseUsdToPhp("0")).toBeNull();
    expect(parseUsdToPhp("abc")).toBeNull();
  });
});

describe("loadEffectiveEnv", () => {
  it("layers the database over process.env (DB, then env, then default)", async () => {
    const { db } = fakeDb(() => [
      { key: "default_provider", value: "openai" },
      { key: "default_extract_model", value: "gpt-4o-mini" },
      { key: "default_judge_model", value: "gpt-4o" },
    ]);
    const effective = await getEffectiveSettings(db);
    expect(effective.provider).toBe("openai");
    expect(effective.judgeModel).toBe("gpt-4o");
  });

  it("uses env only, and logs, when the settings table cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      query: async () => {
        throw new Error('relation "app_settings" does not exist');
      },
    } as unknown as Queryable;
    expect(await loadEffectiveEnv(broken)).toBe(process.env);
    expect(error).toHaveBeenCalled();
  });
});
