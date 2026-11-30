import type { Pool } from "pg";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { embedTexts, getEmbeddingConfig } from "@/lib/llm/embeddings";
import { embedResume } from "@/lib/rag/embedResume";
import { insertRequirementVersion, setRequirementEmbeddings } from "@/lib/rag/jobRequirements";
import { explodeCriteria } from "@/lib/rag/requirements";
import { toVectorLiteral } from "@/lib/rag/vector";
import { withTransaction } from "@/lib/records/db";

export interface ReindexOptions {
  /** Only rows that have no embedding at all (never indexed, or an embed that failed). */
  missingOnly?: boolean;
  /** Re-embed every resume, even those already on the current model. */
  force?: boolean;
  /** Count what would change; no model calls, no writes. */
  dryRun?: boolean;
}

export interface ReindexCounts {
  jobsBackfilled: number;
  resumes: number;
  chunks: number;
  requirements: number;
  failedResumes: number;
}

async function backfillRequirements(pool: Pool, dryRun: boolean): Promise<number> {
  const jobs = await pool.query<{ id: string; criteria: unknown; requirements_version: number }>(
    `SELECT j.id, j.criteria, j.requirements_version FROM job_descriptions j
      WHERE NOT EXISTS (SELECT 1 FROM job_requirements r WHERE r.job_description_id = j.id)`,
  );
  let count = 0;
  for (const job of jobs.rows) {
    const drafts = explodeCriteria(parseHrCriteriaJson(JSON.stringify(job.criteria ?? null)));
    if (drafts.length === 0) continue;
    count += 1;
    if (!dryRun) await insertRequirementVersion(pool, job.id, job.requirements_version, drafts);
  }
  return count;
}

async function reembedResume(pool: Pool, resumeId: string, model: string): Promise<number> {
  const chunks = await pool.query<{ id: string; content: string }>(
    "SELECT id, content FROM resume_chunks WHERE resume_id = $1 ORDER BY ordinal",
    [resumeId],
  );
  if (chunks.rows.length === 0) {
    // Never chunked (legacy row, or an earlier embed failed): chunk it now.
    const res = await embedResume(pool, resumeId, { force: true });
    return res.status === "embedded" ? res.chunks : 0;
  }
  const vectors = await embedTexts(chunks.rows.map((c) => c.content));
  await withTransaction(pool, async (db) => {
    await db.query(
      `UPDATE resume_chunks c SET embedding = v.e::vector
         FROM unnest($1::bigint[], $2::text[]) AS v(id, e)
        WHERE c.id = v.id`,
      [chunks.rows.map((c) => c.id), vectors.map(toVectorLiteral)],
    );
    await db.query("UPDATE resumes SET embedding_model = $2 WHERE id = $1", [resumeId, model]);
  });
  return chunks.rows.length;
}

/**
 * Re-embeds after an embedding-model change (same dimension), and heals rows left unindexed by a
 * failed embed. One transaction per resume, so an interrupted run resumes where it stopped.
 */
export async function reindexAll(pool: Pool, options: ReindexOptions = {}): Promise<ReindexCounts> {
  const { missingOnly = false, force = false, dryRun = false } = options;
  const model = getEmbeddingConfig().model;
  const counts: ReindexCounts = {
    jobsBackfilled: 0,
    resumes: 0,
    chunks: 0,
    requirements: 0,
    failedResumes: 0,
  };

  counts.jobsBackfilled = await backfillRequirements(pool, dryRun);

  const resumeFilter = force ? "" : missingOnly ? "WHERE embedding_model IS NULL" : "WHERE embedding_model IS DISTINCT FROM $1";
  const resumeParams = force || missingOnly ? [] : [model];
  const resumes = await pool.query<{ id: string }>(
    `SELECT id FROM resumes ${resumeFilter} ORDER BY created_at`,
    resumeParams,
  );

  for (const { id } of resumes.rows) {
    if (dryRun) {
      const n = await pool.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM resume_chunks WHERE resume_id = $1",
        [id],
      );
      counts.resumes += 1;
      counts.chunks += Number(n.rows[0]?.n ?? 0);
      continue;
    }
    try {
      counts.chunks += await reembedResume(pool, id, model);
      counts.resumes += 1;
    } catch (err) {
      counts.failedResumes += 1;
      console.error("[reindex] resume failed", id, err);
    }
  }

  const reqs = await pool.query<{ id: string; label: string }>(
    `SELECT id, label FROM job_requirements
      WHERE kind <> 'yoe' ${missingOnly ? "AND embedding IS NULL" : ""}
      ORDER BY job_description_id, ordinal`,
  );
  counts.requirements = reqs.rows.length;
  if (!dryRun && reqs.rows.length > 0) {
    const vectors = await embedTexts(reqs.rows.map((r) => r.label));
    await setRequirementEmbeddings(pool, reqs.rows.map((r) => r.id), vectors);
  }
  return counts;
}
