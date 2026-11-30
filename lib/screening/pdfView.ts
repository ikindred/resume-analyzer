/**
 * Adapter from the v2 candidate data (criterion scores + cited chunks) to the `ResumeAnalysis`
 * shape that `lib/pdfReport.ts` consumes. Pure, no I/O.
 * The "recommendation" label is derived from the score for display only.
 */
import type {
  CriteriaRating,
  CriteriaRatingValue,
  Recommendation,
  ResumeAnalysis,
  ResumeBodyFacts,
} from "@/lib/analyzeResume";
import type { EvidenceChunk } from "@/lib/records/evidence";
import type { ShortlistItem } from "@/lib/records/shortlist";
import { SHORTLIST_MIN_SCORE } from "@/lib/records/shortlistStats";
import { narrative } from "@/lib/screening/summaryView";

const CONSIDER_MIN_SCORE = 45;
const MAX_QUOTES_PER_CRITERION = 2;
const MAX_QUOTE_CHARS = 220;

export interface PdfViewInput {
  item: Pick<ShortlistItem, "fullName" | "rankScore" | "gated" | "summary" | "criteria" | "body">;
  requirements: ReadonlyArray<{ id: string; label: string }>;
  chunks: ReadonlyArray<EvidenceChunk>;
  contact: { email: string; phone: string; location: string };
}

export function recommendationFor(score: number, gated: boolean): Recommendation {
  if (gated) return "Not a Match";
  if (score >= SHORTLIST_MIN_SCORE) return "Strong Candidate";
  if (score >= CONSIDER_MIN_SCORE) return "Consider for Interview";
  return "Not a Match";
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_QUOTE_CHARS ? `${flat.slice(0, MAX_QUOTE_CHARS - 1)}…` : flat;
}

export function toResumeAnalysis(input: PdfViewInput): ResumeAnalysis {
  const { item, requirements, chunks, contact } = input;
  const labelById = new Map(requirements.map((r) => [r.id, r.label] as const));
  const chunkById = new Map(chunks.map((c) => [c.id, c] as const));
  const body = (item.body ?? {}) as Partial<ResumeBodyFacts>;
  const { strengths, concerns } = narrative(item.summary);

  const criteriaRatings: CriteriaRating[] = (item.criteria ?? []).map((c) => {
    const cited = c.evidenceChunkIds
      .map((id) => chunkById.get(id))
      .filter((chunk): chunk is EvidenceChunk => chunk !== undefined)
      .slice(0, MAX_QUOTES_PER_CRITERION);
    const quotes = cited.map((chunk) => `${chunk.tag}: "${clip(chunk.content)}"`);
    return {
      criterion: labelById.get(c.requirementId) ?? "Requirement",
      rating: clamp(Math.round(c.rating), 1, 5) as CriteriaRatingValue,
      evidence: [c.rationale ?? "", ...quotes].filter((part) => part.trim()).join(" | "),
    };
  });

  return {
    candidateName: body.candidateName || item.fullName,
    contactInfo: { ...contact },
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
}
