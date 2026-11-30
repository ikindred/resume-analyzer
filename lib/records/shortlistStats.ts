/**
 * Counts for the job header tiles. "Shortlisted" here is the design's definition (a non-gated
 * candidate scoring at least SHORTLIST_MIN_SCORE), not the recruiter's pipeline status. Display
 * only: the order never depends on it.
 */
import type { ShortlistItem } from "@/lib/records/shortlist";

export const SHORTLIST_MIN_SCORE = 70;

export interface ShortlistStats {
  screened: number;
  passed: number;
  gated: number;
  shortlisted: number;
  fromUpload: number;
  fromPool: number;
}

export function summarizeShortlist(
  items: ReadonlyArray<Pick<ShortlistItem, "gated" | "rankScore" | "source">>,
): ShortlistStats {
  const passed = items.filter((i) => !i.gated);
  return {
    screened: items.length,
    passed: passed.length,
    gated: items.length - passed.length,
    shortlisted: passed.filter((i) => i.rankScore >= SHORTLIST_MIN_SCORE).length,
    fromUpload: items.filter((i) => i.source !== "talent_pool").length,
    fromPool: items.filter((i) => i.source === "talent_pool").length,
  };
}
