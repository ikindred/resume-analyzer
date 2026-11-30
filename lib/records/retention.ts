import { MAX_RETENTION_MONTHS, MIN_RETENTION_MONTHS } from "@/lib/schemas/settings";

export const DEFAULT_RETENTION_MONTHS = 12;

/** `RETENTION_MONTHS` env, clamped to 1–120; invalid or unset → 12. */
export function getRetentionMonths(
  env: Record<string, string | undefined> = process.env,
): number {
  const n = Number.parseInt(env.RETENTION_MONTHS ?? "", 10);
  if (!Number.isFinite(n)) return DEFAULT_RETENTION_MONTHS;
  return Math.min(MAX_RETENTION_MONTHS, Math.max(MIN_RETENTION_MONTHS, n));
}

/** ISO date (YYYY-MM-DD, UTC) of `from` + `months`, clamping month-end (Jan 31 + 1 → Feb 28/29). */
export function retainUntil(from: Date, months: number): string {
  const total = from.getUTCFullYear() * 12 + from.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(from.getUTCDate(), lastDay);
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/** The later of two ISO dates: re-uploading with consent extends retention, never shortens it. */
export function laterDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}
