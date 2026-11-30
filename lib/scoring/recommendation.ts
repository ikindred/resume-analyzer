/**
 * The screening report's recommendation (CLAUDE.md: code ranks, the model never produces the order).
 * Pure, no I/O. The tier comes from the numbers (score and how many must-haves are missing); the
 * model's overall "fit" read can only HOLD A CANDIDATE BACK, never raise one:
 *
 * - not_for_interview: a recruiter facts gate failed, OR the model reads the fit as weak, OR too many
 *   must-haves are lacking, OR the score is low.
 * - highly_recommended: a very strong score with at most a tiny share of must-haves lacking, and the
 *   model does not rate the fit as merely moderate.
 * - for_interview: everything in between. The lacking requirements are listed for the recruiter.
 *
 * "Lacking" = a requirement rated at or below `MUST_HAVE_GATE_RATING` (the same line the gate uses).
 */
import { MUST_HAVE_GATE_RATING } from "@/lib/scoring/rankScore";

export type Recommendation = "highly_recommended" | "for_interview" | "not_for_interview";

export const AI_FITS = ["strong", "moderate", "weak"] as const;
export type AiFit = (typeof AI_FITS)[number];

export const RECOMMENDATION_LABEL: Readonly<Record<Recommendation, string>> = {
  highly_recommended: "Highly recommended",
  for_interview: "For interview",
  not_for_interview: "Not for interview",
};

/** Best first: the order of the report. */
export const RECOMMENDATION_ORDER: Readonly<Record<Recommendation, number>> = {
  highly_recommended: 0,
  for_interview: 1,
  not_for_interview: 2,
};

/** Tunable thresholds. Scores are 0-100 (`computeRankScore`). */
export const HIGHLY_MIN_SCORE = 80;
/** At most this share of must-haves may be lacking for "highly recommended" (12 must-haves: 1). */
export const HIGHLY_MAX_MISSED_SHARE = 0.1;
export const INTERVIEW_MIN_SCORE = 55;
/** At most this share (and never fewer than one) may be lacking for "for interview" (12 must-haves: 3). */
export const INTERVIEW_MAX_MISSED_SHARE = 0.25;

/** Must-level requirements: judged against the gate. The experience requirement counts as one. */
const MUST_LEVEL_KINDS: ReadonlySet<string> = new Set(["must", "yoe"]);
/** Soft skills are too subjective to list as "lacking". */
const NICE_LEVEL_KINDS: ReadonlySet<string> = new Set(["nice", "achievement", "school"]);

export interface RecommendCriterion {
  label: string;
  kind: string;
  rating: number;
}

export interface RecommendInput {
  score: number;
  criteria: ReadonlyArray<RecommendCriterion>;
  /** Failed recruiter facts gates (max companies, max gap), already in readable form. */
  factsFailed?: ReadonlyArray<string>;
  /** The model's overall read of the fit; null/undefined when unknown (older screenings). */
  aiFit?: AiFit | null;
}

export interface Lacking {
  must: string[];
  nice: string[];
  facts: string[];
}

export interface RecommendationResult {
  tier: Recommendation;
  lacking: Lacking;
  mustTotal: number;
  /** One line for the report row. */
  reason: string;
}

export function recommend(input: RecommendInput): RecommendationResult {
  const factsFailed = [...(input.factsFailed ?? [])];
  const isLow = (c: RecommendCriterion) => c.rating <= MUST_HAVE_GATE_RATING;

  const mustLevel = input.criteria.filter((c) => MUST_LEVEL_KINDS.has(c.kind));
  const lacking: Lacking = {
    must: mustLevel.filter(isLow).map((c) => c.label),
    nice: input.criteria.filter((c) => NICE_LEVEL_KINDS.has(c.kind) && isLow(c)).map((c) => c.label),
    facts: factsFailed,
  };

  const total = mustLevel.length;
  const missed = lacking.must.length;
  const maxMissedForInterview = Math.max(1, Math.floor(total * INTERVIEW_MAX_MISSED_SHARE));
  const maxMissedForHighly = Math.floor(total * HIGHLY_MAX_MISSED_SHARE);
  const { score, aiFit } = input;

  const shareText = `${missed} of ${total} must-haves`;
  let tier: Recommendation;
  let reason: string;

  if (factsFailed.length > 0) {
    tier = "not_for_interview";
    reason = `Does not meet a screening limit: ${factsFailed[0]}`;
  } else if (aiFit === "weak") {
    tier = "not_for_interview";
    reason = missed > 0 ? `Weak overall fit, lacking ${shareText}` : "Weak overall fit for the role";
  } else if (missed > maxMissedForInterview) {
    tier = "not_for_interview";
    reason = `Lacking ${shareText}`;
  } else if (score < INTERVIEW_MIN_SCORE) {
    tier = "not_for_interview";
    reason = `Low overall score (${score})`;
  } else if (score >= HIGHLY_MIN_SCORE && missed <= maxMissedForHighly && aiFit !== "moderate") {
    tier = "highly_recommended";
    reason = missed === 0 ? `Meets every must-have, score ${score}` : `Very strong, only ${shareText} lacking`;
  } else {
    tier = "for_interview";
    reason = missed === 0 ? "Meets the must-haves" : `Worth interviewing, lacking ${shareText}`;
  }

  return { tier, lacking, mustTotal: total, reason };
}

export interface Reportable {
  id: string;
  tier: Recommendation;
  score: number;
  mustHaveAvg: number | null;
  createdAt: Date | string | number;
}

const time = (value: Date | string | number): number => new Date(value).getTime();

/** Total order for the report: best tier first, then score, must-have average, age, id. */
export function compareReport(a: Reportable, b: Reportable): number {
  const byTier = RECOMMENDATION_ORDER[a.tier] - RECOMMENDATION_ORDER[b.tier];
  if (byTier !== 0) return byTier;
  if (a.score !== b.score) return b.score - a.score;
  const aMust = a.mustHaveAvg ?? 0;
  const bMust = b.mustHaveAvg ?? 0;
  if (aMust !== bMust) return bMust - aMust;
  const byCreated = time(a.createdAt) - time(b.createdAt);
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function isAiFit(value: unknown): value is AiFit {
  return typeof value === "string" && (AI_FITS as readonly string[]).includes(value);
}
