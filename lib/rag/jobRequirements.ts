import type { Pool } from "pg";
import type { HrCriteria } from "@/lib/hrCriteria";
import { embedTexts } from "@/lib/llm/embeddings";
import type { Queryable } from "@/lib/records/db";
import { explodeCriteria, type RequirementDraft } from "@/lib/rag/requirements";
import { toVectorLiteral } from "@/lib/rag/vector";

const COLUMNS_PER_ROW = 6;

/** Replaces the job's requirement rows (embeddings start NULL). Idempotent for the same criteria. */
export async function replaceJobRequirements(
  db: Queryable,
  jobId: string,
  drafts: RequirementDraft[],
): Promise<void> {
  await db.query("DELETE FROM job_requirements WHERE job_description_id = $1", [jobId]);
  if (drafts.length === 0) return;

  const placeholders = drafts.map((_, i) => {
    const base = i * COLUMNS_PER_ROW;
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`;
  });
  const values = drafts.flatMap((d) => [jobId, d.ordinal, d.label, d.kind, d.weight, d.minValue]);
  await db.query(
    `INSERT INTO job_requirements (job_description_id, ordinal, label, kind, weight, min_value)
     VALUES ${placeholders.join(", ")}`,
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

/** Embeds the labels of this job's requirements that have no embedding yet (`yoe` is judged in code). */
export async function embedJobRequirements(db: Queryable, jobId: string): Promise<number> {
  const res = await db.query<{ id: string; label: string }>(
    `SELECT id, label FROM job_requirements
      WHERE job_description_id = $1 AND kind <> 'yoe' AND embedding IS NULL
      ORDER BY ordinal`,
    [jobId],
  );
  if (res.rows.length === 0) return 0;
  const vectors = await embedTexts(res.rows.map((r) => r.label));
  await setRequirementEmbeddings(db, res.rows.map((r) => r.id), vectors);
  return res.rows.length;
}

export interface SaveRequirementsResult {
  requirements: number;
  embedded: boolean;
}

/**
 * Called when a job is saved. The rows always land; embedding is best-effort (a failure is
 * logged and `npm run reindex -- --missing` fills the NULL embeddings later).
 */
export async function saveJobRequirements(
  pool: Pool,
  jobId: string,
  criteria: HrCriteria,
): Promise<SaveRequirementsResult> {
  const drafts = explodeCriteria(criteria);
  await replaceJobRequirements(pool, jobId, drafts);
  try {
    await embedJobRequirements(pool, jobId);
    return { requirements: drafts.length, embedded: true };
  } catch (err) {
    console.error("[rag] requirement embedding failed", jobId, err);
    return { requirements: drafts.length, embedded: false };
  }
}
