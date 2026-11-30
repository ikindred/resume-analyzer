/**
 * Deterministic ranking math (CLAUDE.md: LLMs rate criteria, code ranks). Pure, no I/O.
 * Ordering: non-gated first, score desc, must-have average desc, created_at asc, then id asc.
 */

export interface ScoredCriterion {
  rating: number;
  weight: number;
  kind: string;
}

export interface RankScore {
  /** 0-100, one decimal. */
  score: number;
  /** A must-have rated <= 2, or a failed facts gate. */
  gated: boolean;
  /** Mean rating of the `must` criteria; null when the job has none. */
  mustHaveAvg: number | null;
}

export const MUST_HAVE_GATE_RATING = 2;

export function mustHaveAverage(scores: ReadonlyArray<ScoredCriterion>): number | null {
  const musts = scores.filter((s) => s.kind === "must");
  if (musts.length === 0) return null;
  return musts.reduce((sum, s) => sum + s.rating, 0) / musts.length;
}

export function computeRankScore(
  scores: ReadonlyArray<ScoredCriterion>,
  options: { factsGateFailed?: boolean } = {},
): RankScore {
  const mustFailed = scores.some((s) => s.kind === "must" && s.rating <= MUST_HAVE_GATE_RATING);
  const weightSum = scores.reduce((sum, s) => sum + s.weight, 0) || 1;
  const normalized =
    scores.reduce((sum, s) => sum + ((s.rating - 1) / 4) * s.weight, 0) / weightSum;
  return {
    score: Math.round(normalized * 1000) / 10,
    gated: mustFailed || options.factsGateFailed === true,
    mustHaveAvg: mustHaveAverage(scores),
  };
}

export interface Rankable {
  id: string;
  gated: boolean;
  score: number;
  mustHaveAvg: number | null;
  createdAt: Date | string | number;
}

const time = (value: Date | string | number): number => new Date(value).getTime();

/** Total order for `Array.sort`: the same inputs always give the same shortlist. */
export function compareRanked(a: Rankable, b: Rankable): number {
  if (a.gated !== b.gated) return a.gated ? 1 : -1;
  if (a.score !== b.score) return b.score - a.score;
  const aMust = a.mustHaveAvg ?? 0;
  const bMust = b.mustHaveAvg ?? 0;
  if (aMust !== bMust) return bMust - aMust;
  const byCreated = time(a.createdAt) - time(b.createdAt);
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
