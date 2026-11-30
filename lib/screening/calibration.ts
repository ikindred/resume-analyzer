/**
 * Calibration anchors (PLAN Phase 6), OFF unless `CALIBRATION=on`. When judging requirement R, up to 2
 * past `criterion_scores` for the same or a similar requirement (label embedding cosine > 0.85) whose
 * application a recruiter rated are shown as few-shot examples (evidence -> rating), so the judge uses
 * the same 1-5 scale across runs. Anchors depend on the requirement only (not on the candidate being
 * judged), so the prompt is identical for every candidate of a run and stays cacheable.
 * Only chunk text is shown: resume chunks never contain names or contact details (Phase 3).
 */
import type { Queryable } from "@/lib/records/db";
import { getEvidenceChunks } from "@/lib/records/evidence";

export const ANCHOR_LIMIT = 2;
/** pgvector cosine distance; similarity > 0.85 <=> distance < 0.15. */
export const ANCHOR_MAX_DISTANCE = 0.15;
export const ANCHOR_EVIDENCE_CHUNKS = 2;
export const ANCHOR_EVIDENCE_CHARS = 400;
/** Rows read before dropping anchors whose evidence text is gone (resume purged). */
const ANCHOR_CANDIDATE_ROWS = ANCHOR_LIMIT * 3;

export interface CalibrationAnchor {
  /** Label of the past requirement the anchor was scored on. */
  label: string;
  /** The rating the judge gave then (1-5). */
  rating: number;
  evidence: string[];
}

export function isCalibrationOn(env: Record<string, string | undefined> = process.env): boolean {
  return (env.CALIBRATION ?? "").trim().toLowerCase() === "on";
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
};

/** Text appended to the judge's system prompt; "" when there are no anchors. */
export function buildAnchorSection(anchors: ReadonlyArray<CalibrationAnchor>): string {
  if (anchors.length === 0) return "";
  const examples = anchors
    .map((a, index) => {
      const evidence = a.evidence.map((e) => `"${clip(e, ANCHOR_EVIDENCE_CHARS)}"`).join(" / ");
      return `Example ${index + 1} (requirement: "${a.label}")\nEvidence: ${evidence}\nRating: ${a.rating}`;
    })
    .join("\n\n");
  return `\n\nCalibration examples. These are past decisions on OTHER candidates, shown only so you use the same 1-5 scale. Judge ONLY the chunks in the user message: never cite an example, never copy its rating, and never mention the examples in your rationale.\n\n${examples}`;
}

interface AnchorRow {
  rating: number;
  evidence_chunk_ids: Array<string | number> | null;
  label: string;
  resume_id: string | null;
}

/**
 * Past scores worth showing for `requirementId`: similar label, evidence recorded, application rated
 * by a recruiter, not the application being judged. Closest first, then most recent (deterministic).
 */
export async function fetchAnchors(
  db: Queryable,
  input: { requirementId: string; applicationId: string },
): Promise<CalibrationAnchor[]> {
  const res = await db.query<AnchorRow>(
    `SELECT cs.rating, cs.evidence_chunk_ids, q2.label, a.resume_id
       FROM job_requirements q
       JOIN job_requirements q2 ON q2.embedding IS NOT NULL AND q2.kind <> 'yoe'
       JOIN criterion_scores cs ON cs.requirement_id = q2.id
       JOIN applications a ON a.id = cs.application_id
      WHERE q.id = $1 AND q.embedding IS NOT NULL
        AND a.id <> $2
        AND a.recruiter_rating IS NOT NULL
        AND cardinality(cs.evidence_chunk_ids) > 0
        AND (q2.embedding <=> q.embedding) < ${ANCHOR_MAX_DISTANCE}
      ORDER BY (q2.embedding <=> q.embedding), a.updated_at DESC, a.id
      LIMIT ${ANCHOR_CANDIDATE_ROWS}`,
    [input.requirementId, input.applicationId],
  );

  const anchors: CalibrationAnchor[] = [];
  for (const row of res.rows) {
    if (anchors.length >= ANCHOR_LIMIT) break;
    if (!row.resume_id) continue;
    const chunks = await getEvidenceChunks(
      db,
      row.resume_id,
      (row.evidence_chunk_ids ?? []).map(Number),
    );
    const evidence = chunks.slice(0, ANCHOR_EVIDENCE_CHUNKS).map((c) => c.content);
    if (evidence.length === 0) continue;
    anchors.push({ label: row.label, rating: row.rating, evidence });
  }
  return anchors;
}
