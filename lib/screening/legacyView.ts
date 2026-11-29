/**
 * Maps a pipeline shortlist row onto the v1 `RankedCandidate` / `ResumeAnalysis` shape so the
 * existing results components keep rendering until the Phase 5 UI rebuild. Pure, no I/O.
 * Contact details stay blank: the shortlist never returns them.
 */
import type {
  CriteriaRating,
  CriteriaRatingValue,
  Recommendation,
  ResumeAnalysis,
  ResumeBodyFacts,
} from "@/lib/analyzeResume";
import type { RankedCandidate } from "@/lib/rankResult";

export interface LegacyRequirement {
  id: string;
  label: string;
}

export interface LegacyCriterion {
  requirementId: string;
  rating: number;
  rationale: string | null;
}

/** The fields of a `GET /api/jobs/:id/shortlist?detail=1` item this view reads (JSON, so dates are strings). */
export interface LegacyItem {
  rank: number;
  fileName: string;
  fullName: string;
  rankScore: number;
  gated: boolean;
  candidateId: string;
  resumeId: string | null;
  summary: unknown;
  criteria?: LegacyCriterion[];
  body?: Record<string, unknown>;
}

/** Display-only thresholds for the v1 "recommendation" label; the order never depends on them. */
const STRONG_MIN_SCORE = 70;
const CONSIDER_MIN_SCORE = 45;

export function recommendationFor(score: number, gated: boolean): Recommendation {
  if (gated) return "Not a Match";
  if (score >= STRONG_MIN_SCORE) return "Strong Candidate";
  if (score >= CONSIDER_MIN_SCORE) return "Consider for Interview";
  return "Not a Match";
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** v2 summaries hold bullet arrays; a v1 summary (backfilled rows) holds one string each. */
function narrative(summary: unknown): { strengths: string[]; concerns: string[] } {
  const s = (summary ?? {}) as Record<string, unknown>;
  const toList = (value: unknown): string[] =>
    typeof value === "string" ? (value.trim() ? [value.trim()] : []) : strings(value);
  return { strengths: toList(s.strengths), concerns: toList(s.concerns) };
}

export function toRankedCandidate(
  item: LegacyItem,
  requirements: ReadonlyArray<LegacyRequirement>,
): RankedCandidate {
  const labelById = new Map(requirements.map((r) => [r.id, r.label] as const));
  const body = (item.body ?? {}) as Partial<ResumeBodyFacts>;
  const { strengths, concerns } = narrative(item.summary);

  const criteriaRatings: CriteriaRating[] = (item.criteria ?? []).map((c) => ({
    criterion: labelById.get(c.requirementId) ?? "Requirement",
    rating: clamp(Math.round(c.rating), 1, 5) as CriteriaRatingValue,
    evidence: c.rationale ?? "",
  }));

  const analysis: ResumeAnalysis = {
    candidateName: body.candidateName || item.fullName,
    contactInfo: { email: "", phone: "", location: "" },
    summary: body.summary ?? "",
    skills: body.skills ?? [],
    skillsSections: body.skillsSections ?? [],
    standaloneProjects: body.standaloneProjects ?? [],
    experience: body.experience ?? [],
    education: body.education ?? [],
    certificates: body.certificates ?? [],
    trainings: body.trainings ?? [],
    criteriaRatings,
    goodThings: strengths,
    badThings: concerns,
    assessment: {
      strengths: strengths.join(" "),
      concerns: concerns.join(" "),
      fitScore: clamp(Math.round(item.rankScore / 10), 1, 10),
      justification: item.gated ? "A must-have requirement or a screening gate was not met." : "",
    },
    recommendation: recommendationFor(item.rankScore, item.gated),
  };

  return {
    rank: item.rank,
    fileName: item.fileName,
    rankScore: item.rankScore,
    analysis,
    record: {
      persisted: true,
      candidateId: item.candidateId,
      resumeId: item.resumeId ?? "",
      deduped: false,
    },
  };
}
