/** Client-side filters for the talent pool directory (the semantic search itself is Phase 6). */

export interface PoolCandidate {
  candidateId: string;
  fullName: string;
  title: string;
  totalYears: number | null;
  skills: string[];
  status: string | null;
  lastScore: number | null;
  /** ISO timestamp. */
  lastScreenedAt: string | null;
  applicationId: string | null;
  jobId: string | null;
}

export interface PoolFilters {
  query: string;
  minYears: boolean;
  notRejected: boolean;
  activeRecently: boolean;
}

export const MIN_YEARS_FILTER = 3;
export const ACTIVE_WITHIN_DAYS = 183;
/** The same window as the server filter `screenedWithinMonths`. */
export const ACTIVE_WITHIN_MONTHS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

export const NO_FILTERS: PoolFilters = {
  query: "",
  minYears: false,
  notRejected: false,
  activeRecently: false,
};

export function filterPool(
  rows: ReadonlyArray<PoolCandidate>,
  filters: PoolFilters,
  now: Date = new Date(),
): PoolCandidate[] {
  const words = filters.query.toLowerCase().split(/\s+/).filter(Boolean);
  const cutoff = now.getTime() - ACTIVE_WITHIN_DAYS * DAY_MS;

  return rows.filter((row) => {
    if (words.length > 0) {
      const haystack = [row.fullName, row.title, ...row.skills].join(" ").toLowerCase();
      if (!words.every((word) => haystack.includes(word))) return false;
    }
    if (filters.minYears && !(row.totalYears !== null && row.totalYears >= MIN_YEARS_FILTER)) return false;
    if (filters.notRejected && row.status === "rejected") return false;
    if (filters.activeRecently) {
      const screened = row.lastScreenedAt ? Date.parse(row.lastScreenedAt) : Number.NaN;
      if (!(screened >= cutoff)) return false;
    }
    return true;
  });
}
