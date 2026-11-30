import { embedTexts } from "@/lib/llm/embeddings";
import type { Queryable } from "@/lib/records/db";
import type { RequirementDraft } from "@/lib/rag/requirements";
import { toVectorLiteral } from "@/lib/rag/vector";

const SHARED_PARAMS = 2; // $1 job id, $2 version
const COLUMNS_PER_ROW = 5; // ordinal, label, kind, weight, min_value

/**
 * Writes one version of a job's requirement rows. Rows of other versions are never touched: old
 * criterion_scores still reference them until their application is re-scored.
 *
 * With `copyEmbeddingsFrom`, a row whose kind is not `yoe` and whose label matches (case-insensitive)
 * a row of that earlier version inherits its embedding in the same statement, so an edit only
 * embeds the labels that are really new. Other embeddings start NULL (`embedJobRequirements`).
 */
export async function insertRequirementVersion(
  db: Queryable,
  jobId: string,
  version: number,
  drafts: ReadonlyArray<RequirementDraft>,
  copyEmbeddingsFrom: number | null = null,
): Promise<void> {
  if (drafts.length === 0) return;

  const copy = copyEmbeddingsFrom !== null;
  const base = copy ? SHARED_PARAMS + 1 : SHARED_PARAMS;
  const rows = drafts.map((_, i) => {
    const p = base + i * COLUMNS_PER_ROW;
    const embedding = copy
      ? `(SELECT o.embedding FROM job_requirements o
           WHERE o.job_description_id = $1 AND o.version = $3 AND o.kind <> 'yoe'
             AND o.embedding IS NOT NULL AND lower(o.label) = lower($${p + 2})
           ORDER BY o.ordinal LIMIT 1)`
      : "NULL::vector";
    // Explicit casts: a bare NULL in a CASE is typed text and would not fit the vector column.
    return `($1, $2, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5},
      CASE WHEN $${p + 3} = 'yoe' THEN NULL::vector ELSE ${embedding} END)`;
  });
  const values: unknown[] = [jobId, version];
  if (copy) values.push(copyEmbeddingsFrom);
  drafts.forEach((d) => values.push(d.ordinal, d.label, d.kind, d.weight, d.minValue));

  await db.query(
    `INSERT INTO job_requirements
       (job_description_id, version, ordinal, label, kind, weight, min_value, embedding)
     VALUES ${rows.join(", ")}`,
    values,
  );
}

/** Writes `vectors[i]` onto requirement `ids[i]`. */
export async function setRequirementEmbeddings(
  db: Queryable,
  ids: string[],
  vectors: number[][],
): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `UPDATE job_requirements r SET embedding = v.e::vector
       FROM unnest($1::uuid[], $2::text[]) AS v(id, e)
      WHERE r.id = v.id`,
    [ids, vectors.map(toVectorLiteral)],
  );
}

/**
 * Embeds the labels of this job's CURRENT-version requirements that have no embedding yet (`yoe` is
 * judged in code). Older versions are only kept for old scores and are never embedded here.
 */
export async function embedJobRequirements(db: Queryable, jobId: string): Promise<number> {
  const res = await db.query<{ id: string; label: string }>(
    `SELECT r.id, r.label
       FROM job_requirements r
       JOIN job_descriptions j ON j.id = r.job_description_id AND r.version = j.requirements_version
      WHERE r.job_description_id = $1 AND r.kind <> 'yoe' AND r.embedding IS NULL
      ORDER BY r.ordinal`,
    [jobId],
  );
  if (res.rows.length === 0) return 0;
  const vectors = await embedTexts(res.rows.map((r) => r.label));
  await setRequirementEmbeddings(db, res.rows.map((r) => r.id), vectors);
  return res.rows.length;
}
