/** Upload limits and batch concurrency shared by the API routes and the upload UI. */

export const MAX_RESUME_FILES = 25;
export const MAX_RESUME_BYTES = 5 * 1024 * 1024;

const DEFAULT_CONCURRENCY = 4;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 8;

/** `SCREENING_CONCURRENCY` as an integer in [1, 8]; unset or invalid → 4. */
export function getScreeningConcurrency(
  raw: string | undefined = process.env.SCREENING_CONCURRENCY,
): number {
  const n = Number(raw?.trim());
  if (!raw?.trim() || !Number.isInteger(n)) return DEFAULT_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, n));
}
