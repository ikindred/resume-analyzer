/**
 * Re-score (PLAN §7.2): refresh applications scored on an older requirements version. It is the
 * talent pool "add to job" path pointed at existing applications: each stale application becomes a
 * `run_files` row that names its stored resume (no bytes), so the worker only judges and summarizes
 * against the current requirements. Nothing is extracted or embedded for the resumes (the only
 * embedding call is a no-op unless the job's current labels were never embedded).
 *
 * An application whose file fails keeps its previous scores: the worker saves each application in
 * one transaction.
 */
import type { Pool } from "pg";
import { getEmbeddingConfig } from "@/lib/llm/embeddings";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { getBoss } from "@/lib/queue/boss";
import { enqueueScreenFiles } from "@/lib/queue/jobs";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { withTransaction, type Queryable } from "@/lib/records/db";
import { createRun, deleteRun, insertPoolRunFiles, type NewPoolRunFile } from "@/lib/records/runs";
import { loadEffectiveEnv } from "@/lib/settings/settings";

export interface StaleEntry extends NewPoolRunFile {
  applicationId: string;
}

/**
 * Scored applications on an older version whose resume is still stored and indexed and whose
 * candidate is inside the retention window. Each uses ITS OWN resume (not the candidate's latest).
 */
export async function findStaleEntries(db: Queryable, jobId: string): Promise<StaleEntry[]> {
  const res = await db.query<{
    application_id: string;
    resume_id: string;
    file_name: string;
    file_sha256: string;
  }>(
    `SELECT a.id AS application_id, r.id AS resume_id, r.file_name, r.file_sha256
       FROM applications a
       JOIN job_descriptions j ON j.id = a.job_description_id
       JOIN candidates c ON c.id = a.candidate_id
       JOIN resumes r ON r.id = a.resume_id
      WHERE a.job_description_id = $1
        AND a.rank_score IS NOT NULL
        AND COALESCE(a.requirements_version, 1) < j.requirements_version
        AND r.embedding_model IS NOT NULL
        AND (c.retain_until IS NULL OR c.retain_until >= CURRENT_DATE)
      ORDER BY a.created_at, a.id`,
    [jobId],
  );
  return res.rows.map((row) => ({
    applicationId: row.application_id,
    resumeId: row.resume_id,
    fileName: row.file_name,
    fileSha256: row.file_sha256,
  }));
}

export type StartRescoreResult =
  | { ok: true; runId: string; jobId: string; total: number }
  | { ok: false; status: 400 | 404; error: string };

export async function startRescoreRun(
  pool: Pool,
  jobId: string,
  selection: SelectionInput,
): Promise<StartRescoreResult> {
  // A bad provider/model throws LlmSelectionError (400 via llmErrorResponse) before anything is stored.
  const env = await loadEffectiveEnv(pool);
  const judge = resolveSelection(selection, "judge", env);
  const extract = resolveSelection({ provider: judge.provider }, "extract", env);

  const found = await pool.query<{ status: string; requirements_version: number; n: number }>(
    `SELECT j.status, j.requirements_version,
            (SELECT count(*)::int FROM job_requirements r
              WHERE r.job_description_id = j.id AND r.version = j.requirements_version) AS n
       FROM job_descriptions j WHERE j.id = $1`,
    [jobId],
  );
  const job = found.rows[0];
  if (!job) return { ok: false, status: 404, error: "Job not found." };
  if (job.status === "archived") {
    return { ok: false, status: 400, error: "This job is archived. Restore it before re-scoring." };
  }
  if (job.n === 0) {
    return { ok: false, status: 400, error: "This job has no requirements to screen against." };
  }

  // Normally a no-op: the editor embedded the new labels when it saved them.
  await embedJobRequirements(pool, jobId);

  const entries = await findStaleEntries(pool, jobId);
  if (entries.length === 0) return { ok: false, status: 400, error: "No stale scores to refresh." };

  const { runId, fileIds } = await withTransaction(pool, async (db) => {
    const id = await createRun(db, {
      jobDescriptionId: jobId,
      provider: judge.provider,
      extractModel: extract.model,
      judgeModel: judge.model,
      embeddingModel: getEmbeddingConfig().model,
      total: entries.length,
      requirementsVersion: job.requirements_version,
    });
    return { runId: id, fileIds: await insertPoolRunFiles(db, id, entries) };
  });

  try {
    await enqueueScreenFiles(await getBoss(), fileIds);
  } catch (err) {
    await deleteRun(pool, runId).catch((e) => console.error("[rescore] cleanup failed", e));
    throw err;
  }
  return { ok: true, runId, jobId, total: entries.length };
}
