/**
 * "Add to job & screen" (PLAN Phase 6): puts talent pool candidates into a screening run WITHOUT
 * re-ingesting them. Each entry is a `run_files` row that points at a stored resume
 * (`resume_id`, no bytes). The worker reuses the resume's chunks and only judges + summarizes, so
 * the run's `llm_usage` has no `embed` rows for the candidates.
 */
import type { Pool } from "pg";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { getEmbeddingConfig } from "@/lib/llm/embeddings";
import { getBoss } from "@/lib/queue/boss";
import { enqueueScreenFiles } from "@/lib/queue/jobs";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { withTransaction, type Queryable } from "@/lib/records/db";
import { createRun, deleteRun, insertPoolRunFiles, type NewPoolRunFile } from "@/lib/records/runs";
import { loadEffectiveEnv } from "@/lib/settings/settings";

export type PoolSkipReason = "not_found" | "expired" | "not_indexed" | "already_on_job";

export interface PoolSkip {
  candidateId: string;
  reason: PoolSkipReason;
}

export interface PoolEntry extends NewPoolRunFile {
  candidateId: string;
}

interface EntryRow {
  candidate_id: string;
  active: boolean;
  on_job: boolean;
  resume_id: string | null;
  file_name: string | null;
  file_sha256: string | null;
}

/**
 * Which of these candidates can be screened for the job: still retained, has an indexed resume (the
 * latest one), and has not applied to the job yet. Input order is kept; duplicates collapse.
 */
export async function resolvePoolEntries(
  db: Queryable,
  jobId: string,
  candidateIds: ReadonlyArray<string>,
): Promise<{ entries: PoolEntry[]; skipped: PoolSkip[] }> {
  const unique = Array.from(new Set(candidateIds));
  const res = await db.query<EntryRow>(
    `SELECT cand.id AS candidate_id,
            (cand.retain_until IS NULL OR cand.retain_until >= CURRENT_DATE) AS active,
            EXISTS (SELECT 1 FROM applications a
                     WHERE a.candidate_id = cand.id AND a.job_description_id = $2) AS on_job,
            r.id AS resume_id, r.file_name, r.file_sha256
       FROM candidates cand
       LEFT JOIN LATERAL (
         SELECT id, file_name, file_sha256 FROM resumes
          WHERE candidate_id = cand.id AND embedding_model IS NOT NULL
          ORDER BY created_at DESC LIMIT 1
       ) r ON true
      WHERE cand.id = ANY($1::uuid[])`,
    [unique, jobId],
  );
  const byId = new Map<string, EntryRow>();
  res.rows.forEach((row) => byId.set(row.candidate_id, row));

  const entries: PoolEntry[] = [];
  const skipped: PoolSkip[] = [];
  unique.forEach((candidateId) => {
    const row = byId.get(candidateId);
    if (!row) skipped.push({ candidateId, reason: "not_found" });
    else if (!row.active) skipped.push({ candidateId, reason: "expired" });
    else if (row.on_job) skipped.push({ candidateId, reason: "already_on_job" });
    else if (!row.resume_id || !row.file_name || !row.file_sha256) skipped.push({ candidateId, reason: "not_indexed" });
    else {
      entries.push({ candidateId, resumeId: row.resume_id, fileName: row.file_name, fileSha256: row.file_sha256 });
    }
  });
  return { entries, skipped };
}

export interface StartPoolRunInput {
  jobId: string;
  candidateIds: ReadonlyArray<string>;
  /** `provider` plus `model` = the judge model; the Settings defaults when omitted. */
  selection: SelectionInput;
}

export type StartPoolRunResult =
  | { ok: true; runId: string; jobId: string; total: number; skipped: PoolSkip[] }
  | { ok: false; status: 400 | 404; error: string; skipped: PoolSkip[] };

export async function startPoolRun(pool: Pool, input: StartPoolRunInput): Promise<StartPoolRunResult> {
  // A bad provider/model throws LlmSelectionError (400 via llmErrorResponse) before anything is stored.
  const env = await loadEffectiveEnv(pool);
  const judge = resolveSelection(input.selection, "judge", env);
  const extract = resolveSelection({ provider: judge.provider }, "extract", env);

  const found = await pool.query<{ status: string; requirements_version: number; n: number }>(
    `SELECT j.status, j.requirements_version,
            (SELECT count(*)::int FROM job_requirements r
              WHERE r.job_description_id = j.id AND r.version = j.requirements_version) AS n
       FROM job_descriptions j WHERE j.id = $1`,
    [input.jobId],
  );
  const job = found.rows[0];
  if (!job) return { ok: false, status: 404, error: "Job not found.", skipped: [] };
  if (job.status !== "open") {
    return {
      ok: false,
      status: 400,
      error: `This job is ${job.status}. Only open jobs can take candidates.`,
      skipped: [],
    };
  }
  if (job.n === 0) {
    return { ok: false, status: 400, error: "This job has no requirements to screen against.", skipped: [] };
  }

  // Once per job, at request time (a no-op for an indexed job): the worker never embeds for pool entries.
  await embedJobRequirements(pool, input.jobId);

  const { entries, skipped } = await resolvePoolEntries(pool, input.jobId, input.candidateIds);
  if (entries.length === 0) {
    return { ok: false, status: 400, error: "No one could be added to this job.", skipped };
  }

  const { runId, fileIds } = await withTransaction(pool, async (db) => {
    const id = await createRun(db, {
      jobDescriptionId: input.jobId,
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
    await deleteRun(pool, runId).catch((e) => console.error("[pool] cleanup failed", e));
    throw err;
  }
  return { ok: true, runId, jobId: input.jobId, total: entries.length, skipped };
}
