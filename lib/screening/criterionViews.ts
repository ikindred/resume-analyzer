/** One row of the candidate's criterion list: requirement + rating + the resume text it cites. */
import type { EvidenceChunk } from "@/lib/records/evidence";
import type { ShortlistCriterion } from "@/lib/records/shortlist";

export interface CitedText {
  id: number;
  tag: string;
  text: string;
}

export interface CriterionView {
  requirementId: string;
  label: string;
  kind: string;
  weight: number;
  rating: number;
  confidence: number | null;
  rationale: string;
  chunks: CitedText[];
  /** Experience requirements are judged in code from parsed dates; there is no resume text to quote. */
  computed: boolean;
}

interface RequirementLike {
  id: string;
  label: string;
  kind: string;
  weight: number;
}

/** In requirement order; a requirement with no score (a failed judge call) is left out. */
export function buildCriterionViews(
  requirements: ReadonlyArray<RequirementLike>,
  criteria: ReadonlyArray<ShortlistCriterion>,
  chunks: ReadonlyArray<EvidenceChunk>,
): CriterionView[] {
  const chunkById = new Map(chunks.map((c) => [c.id, c] as const));
  const scoreByRequirement = new Map(criteria.map((c) => [c.requirementId, c] as const));

  return requirements.flatMap((requirement) => {
    const score = scoreByRequirement.get(requirement.id);
    if (!score) return [];
    const cited = score.evidenceChunkIds
      .map((id) => chunkById.get(id))
      .filter((chunk): chunk is EvidenceChunk => chunk !== undefined)
      .map((chunk) => ({ id: chunk.id, tag: chunk.tag, text: chunk.content }));
    return [
      {
        requirementId: requirement.id,
        label: requirement.label,
        kind: requirement.kind,
        weight: requirement.weight,
        rating: score.rating,
        confidence: score.confidence,
        rationale: score.rationale ?? "",
        chunks: cited,
        computed: requirement.kind === "yoe",
      },
    ];
  });
}
