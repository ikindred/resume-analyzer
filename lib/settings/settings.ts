/**
 * Recruiter-editable settings (migration 007 `app_settings`). Precedence: DB, then env, then the
 * built-in default. The DB values are layered over `process.env` so the existing
 * `resolveSelection(..., env)` and `getRetentionMonths(env)` keep working unchanged.
 * A missing table or database never breaks a call: it logs once per cache window and uses env only.
 */
import { getPool } from "@/lib/db";
import { LlmConfigError } from "@/lib/llm/errors";
import { isProviderId, PROVIDER_IDS, type ProviderId } from "@/lib/llm/providers";
import { resolveSelection } from "@/lib/llm/selection";
import type { Queryable } from "@/lib/records/db";
import { getRetentionMonths } from "@/lib/records/retention";
import {
  MAX_RETENTION_MONTHS,
  MIN_RETENTION_MONTHS,
  type SettingsInput,
} from "@/lib/schemas/settings";

export interface StoredSettings {
  defaultProvider?: ProviderId;
  defaultExtractModel?: string;
  defaultJudgeModel?: string;
  retentionMonths?: number;
  usdToPhp?: number;
}

export interface EffectiveSettings {
  provider: ProviderId;
  extractModel: string;
  judgeModel: string;
  retentionMonths: number;
  /** null = no rate configured; the UI then shows USD and never invents a rate. */
  usdToPhp: number | null;
}

const nonEmptyString = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

const positiveNumber = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

const retentionValue = (v: unknown): number | undefined =>
  typeof v === "number" &&
  Number.isInteger(v) &&
  v >= MIN_RETENTION_MONTHS &&
  v <= MAX_RETENTION_MONTHS
    ? v
    : undefined;

/** Invalid rows are ignored, so a bad value can never take the app down. */
export async function getStoredSettings(db: Queryable): Promise<StoredSettings> {
  const res = await db.query<{ key: string; value: unknown }>(
    "SELECT key, value FROM app_settings",
  );
  const byKey = new Map(res.rows.map((r) => [r.key, r.value] as const));
  const provider = byKey.get("default_provider");
  return {
    defaultProvider: isProviderId(provider) ? provider : undefined,
    defaultExtractModel: nonEmptyString(byKey.get("default_extract_model")),
    defaultJudgeModel: nonEmptyString(byKey.get("default_judge_model")),
    retentionMonths: retentionValue(byKey.get("retention_months")),
    usdToPhp: positiveNumber(byKey.get("usd_to_php")),
  };
}

const UPSERT = `INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;

/** Run inside a transaction: the five keys change together or not at all. */
export async function saveSettings(db: Queryable, input: SettingsInput): Promise<void> {
  const entries: Array<[string, unknown]> = [
    ["default_provider", input.defaultProvider],
    ["default_extract_model", input.defaultExtractModel],
    ["default_judge_model", input.defaultJudgeModel],
    ["retention_months", input.retentionMonths],
  ];
  for (const [key, value] of entries) {
    await db.query(UPSERT, [key, JSON.stringify(value)]);
  }
  if (input.usdToPhp === null) {
    await db.query("DELETE FROM app_settings WHERE key = 'usd_to_php'");
  } else {
    await db.query(UPSERT, ["usd_to_php", JSON.stringify(input.usdToPhp)]);
  }
  clearSettingsCache();
}

/** `process.env` or a plain object (Next's `ProcessEnv` type insists on NODE_ENV). */
export type EnvLike = Record<string, string | undefined>;

/** Pure: the stored values layered over `env`. */
export function overlayEnv(stored: StoredSettings, env: EnvLike = process.env): EnvLike {
  const overlay: Record<string, string> = {};
  if (stored.defaultProvider) overlay.DEFAULT_PROVIDER = stored.defaultProvider;
  if (stored.defaultExtractModel) overlay.DEFAULT_EXTRACT_MODEL = stored.defaultExtractModel;
  if (stored.defaultJudgeModel) overlay.DEFAULT_JUDGE_MODEL = stored.defaultJudgeModel;
  if (stored.retentionMonths !== undefined) overlay.RETENTION_MONTHS = String(stored.retentionMonths);
  if (stored.usdToPhp !== undefined) overlay.USD_TO_PHP = String(stored.usdToPhp);
  return { ...env, ...overlay };
}

export function parseUsdToPhp(raw: string | undefined): number | null {
  const n = Number(raw?.trim());
  return raw?.trim() && Number.isFinite(n) && n > 0 ? n : null;
}

/** Pure: what the app will actually use for `env`; a broken env falls back to built-in defaults. */
export function resolveEffective(env: EnvLike): EffectiveSettings {
  const pick = (source: EnvLike) => ({
    extract: resolveSelection(undefined, "extract", source),
    judge: resolveSelection(undefined, "judge", source),
  });
  let selection: ReturnType<typeof pick>;
  try {
    selection = pick(env);
  } catch (err) {
    if (!(err instanceof LlmConfigError)) throw err;
    selection = pick({});
  }
  return {
    provider: selection.judge.provider,
    extractModel: selection.extract.model,
    judgeModel: selection.judge.model,
    retentionMonths: getRetentionMonths(env),
    usdToPhp: parseUsdToPhp(env.USD_TO_PHP),
  };
}

export interface ModelDefaults {
  extract: Record<ProviderId, string>;
  judge: Record<ProviderId, string>;
}

/** The default extraction and judge model for EACH provider (the New screening form switches providers). */
export function defaultModelsByProvider(env: EnvLike): ModelDefaults {
  const pick = (provider: ProviderId, role: "extract" | "judge"): string => {
    try {
      return resolveSelection({ provider }, role, env).model;
    } catch (err) {
      if (!(err instanceof LlmConfigError)) throw err;
      return resolveSelection({ provider }, role, {}).model;
    }
  };
  const build = (role: "extract" | "judge") =>
    PROVIDER_IDS.reduce(
      (acc, provider) => ({ ...acc, [provider]: pick(provider, role) }),
      {} as Record<ProviderId, string>,
    );
  return { extract: build("extract"), judge: build("judge") };
}

const CACHE_TTL_MS = 30_000;
let cache: { at: number; env: EnvLike } | null = null;

export function clearSettingsCache(): void {
  cache = null;
}

/**
 * `process.env` with the DB settings on top. Cached for 30 s when `db` is omitted (the normal
 * call); an injected `db` (tests, one-off scripts) is never cached.
 */
export async function loadEffectiveEnv(db?: Queryable): Promise<EnvLike> {
  if (!db && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.env;

  let env: EnvLike;
  try {
    env = overlayEnv(await getStoredSettings(db ?? getPool()));
  } catch (err) {
    console.error("[settings] could not read app_settings; using environment variables only", err);
    env = process.env;
  }
  if (!db) cache = { at: Date.now(), env };
  return env;
}

export async function getEffectiveSettings(db?: Queryable): Promise<EffectiveSettings> {
  return resolveEffective(await loadEffectiveEnv(db));
}
