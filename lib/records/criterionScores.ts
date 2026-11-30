import type { Queryable } from "@/lib/records/db";

export interface CriterionScoreRow {
  requirementId: string;
  rating: number;
  confidence: number;
  /** Chunk ids of THIS application's resume (already filtered to the retrieved set). */
  evidenceChunkIds: number[];
  rationale: string;
}

const COLUMNS_PER_ROW = 5;

/** Replaces every criterion score of one application (a re-screen overwrites the old ratings). */
export async function replaceCriterionScores(
  db: Queryable,
  applicationId: string,
  rows: ReadonlyArray<CriterionScoreRow>,
): Promise<void> {
  await db.query("DELETE FROM criterion_scores WHERE application_id = $1", [applicationId]);
  if (rows.length === 0) return;

  const placeholders = rows.map((_, i) => {
    const base = 1 + i * COLUMNS_PER_ROW;
    return `($1, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::bigint[], $${base + 5})`;
  });
  const values = rows.flatMap((r) => [
    r.requirementId,
    r.rating,
    r.confidence,
    r.evidenceChunkIds,
    r.rationale,
  ]);
  await db.query(
    `INSERT INTO criterion_scores
       (application_id, requirement_id, rating, confidence, evidence_chunk_ids, rationale)
     VALUES ${placeholders.join(", ")}`,
    [applicationId, ...values],
  );
}
