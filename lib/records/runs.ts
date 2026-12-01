/**
 * `screening_runs` + `run_files` records (migrations 003 and 006). All SQL takes a `Queryable`.
 * A file moves queued -> done | failed exactly once; the run counters move with it in the same
 * transaction, so a pg-boss retry can never count a file twice.
 */
import type { Pool } from "pg";
import { withTransaction, type Queryable } from "@/lib/records/db";

export type RunStatus = "queued" | "running" | "done" | "failed";
export type RunFileStatus = "queued" | "done" | "failed";

const MAX_ERROR_CHARS = 300;

export interface NewRun {
  jobDescriptionId: string;
  provider: string;
  extractModel: string;
  judgeModel: string;
  embeddingModel: string;
  total: number;
  /** The job's requirements version at run time; the worker judges against exactly this version. */
  requirementsVersion: number;
}

export async function createRun(db: Queryable, input: NewRun): Promise<string> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO screening_runs
       (job_description_id, provider, extract_model, judge_model, embedding_model, total,
        requirements_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.jobDescriptionId,
      input.provider,
      input.extractModel,
      input.judgeModel,
      input.embeddingModel,
      input.total,
      input.requirementsVersion,
    ],
  );
  return res.rows[0].id;
}

export interface NewRunFile {
  fileName: string;
  fileSha256: string;
  content: Buffer;
}

/** Returns the new row ids in input order. */
export async function insertRunFiles(
  db: Queryable,
  runId: string,
  files: ReadonlyArray<NewRunFile>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const file of files) {
    const res = await db.query<{ id: string }>(
      `INSERT INTO run_files (run_id, file_name, file_sha256, content)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [runId, file.fileName, file.fileSha256, file.content],
    );
    ids.push(res.rows[0].id);
  }
  return ids;
}

export interface NewPoolRunFile {
  resumeId: string;
  fileName: string;
  fileSha256: string;
}

/**
 * Talent pool entries: a stored resume reused for another job. No bytes (`content` stays NULL), so
 * the worker skips ingest and embedding. Returns the new row ids in input order.
 */
export async function insertPoolRunFiles(
  db: Queryable,
  runId: string,
  entries: ReadonlyArray<NewPoolRunFile>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const entry of entries) {
    const res = await db.query<{ id: string }>(
      `INSERT INTO run_files (run_id, file_name, file_sha256, resume_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [runId, entry.fileName, entry.fileSha256, entry.resumeId],
    );
    ids.push(res.rows[0].id);
  }
  return ids;
}

/** Removes a run that could not be queued (cascades to `run_files`, so no applicant bytes stay behind). */
export async function deleteRun(db: Queryable, runId: string): Promise<void> {
  await db.query("DELETE FROM screening_runs WHERE id = $1", [runId]);
}

export interface RunFileJob {
  id: string;
  runId: string;
  fileName: string;
  status: RunFileStatus;
  /** NULL once the file has been processed. */
  content: Buffer | null;
  /** Set for a talent pool entry: the stored resume to screen (no upload bytes). */
  resumeId: string | null;
  jobDescriptionId: string | null;
  /** Snapshot of the job's requirements version when the run was created (NULL on very old runs). */
  requirementsVersion: number | null;
  provider: string;
  extractModel: string;
  judgeModel: string;
}

export async function getRunFileJob(db: Queryable, id: string): Promise<RunFileJob | null> {
  const res = await db.query<{
    id: string;
    run_id: string;
    file_name: string;
    status: RunFileStatus;
    content: Buffer | null;
    resume_id: string | null;
    job_description_id: string | null;
    requirements_version: number | null;
    provider: string;
    extract_model: string;
    judge_model: string;
  }>(
    `SELECT f.id, f.run_id, f.file_name, f.status, f.content, f.resume_id,
            r.job_description_id, r.requirements_version, r.provider, r.extract_model, r.judge_model
       FROM run_files f JOIN screening_runs r ON r.id = f.run_id
      WHERE f.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    fileName: row.file_name,
    status: row.status,
    content: row.content,
    resumeId: row.resume_id,
    jobDescriptionId: row.job_description_id,
    requirementsVersion: row.requirements_version,
    provider: row.provider,
    extractModel: row.extract_model,
    judgeModel: row.judge_model,
  };
}

export async function markRunRunning(db: Queryable, runId: string): Promise<void> {
  await db.query(
    `UPDATE screening_runs
        SET status = 'running', started_at = COALESCE(started_at, now())
      WHERE id = $1 AND status = 'queued'`,
    [runId],
  );
}

export type FileOutcome =
  | { status: "done"; applicationId: string }
  | { status: "failed"; error: string };

/**
 * Settles one file and advances its run. Call inside the transaction that wrote the results.
 * Returns false when the file was already settled (a retry), so the counters never double count.
 * The run finishes (`done`, or `failed` when no file succeeded) when the last file settles.
 */
export async function finishRunFile(
  db: Queryable,
  id: string,
  outcome: FileOutcome,
): Promise<boolean> {
  const done = outcome.status === "done";
  const settled = await db.query<{ run_id: string }>(
    `UPDATE run_files
        SET status = $2, error = $3, application_id = $4, content = NULL
      WHERE id = $1 AND status = 'queued'
      RETURNING run_id`,
    [
      id,
      outcome.status,
      done ? null : outcome.error.slice(0, MAX_ERROR_CHARS),
      done ? outcome.applicationId : null,
    ],
  );
  const row = settled.rows[0];
  if (!row) return false;

  await db.query(
    `UPDATE screening_runs
        SET completed = completed + $2::int,
            failed = failed + $3::int,
            status = CASE
              WHEN completed + failed + 1 >= total
                THEN CASE WHEN completed + $2::int = 0 THEN 'failed' ELSE 'done' END
              ELSE 'running' END,
            finished_at = CASE WHEN completed + failed + 1 >= total THEN now() ELSE finished_at END,
            error = CASE
              WHEN completed + failed + 1 >= total AND completed + $2::int = 0
                THEN 'Every file failed.' ELSE error END
      WHERE id = $1`,
    [row.run_id, done ? 1 : 0, done ? 0 : 1],
  );
  return true;
}

export function failRunFile(pool: Pool, id: string, error: string): Promise<boolean> {
  return withTransaction(pool, (db) => finishRunFile(db, id, { status: "failed", error }));
}

export interface RunFileSummary {
  id: string;
  fileName: string;
  status: RunFileStatus;
  error: string | null;
  applicationId: string | null;
}

export interface RunSummary {
  id: string;
  jobDescriptionId: string | null;
  status: RunStatus;
  total: number;
  completed: number;
  failed: number;
  error: string | null;
  provider: string;
  extractModel: string;
  judgeModel: string;
  embeddingModel: string;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  /** Sum of `llm_usage.cost_usd` for the run; unpriced calls count as 0. */
  costUsd: number;
  files: RunFileSummary[];
}

/**
 * The newest run of a job that has not finished. Screening only advances while someone watches it
 * (there is no always-on worker), so the job page uses this to pick a run back up after the tab
 * that started it was closed.
 */
export async function getActiveRunId(db: Queryable, jobId: string): Promise<string | null> {
  const res = await db.query<{ id: string }>(
    `SELECT id FROM screening_runs
      WHERE job_description_id = $1 AND status IN ('queued', 'running')
      ORDER BY created_at DESC
      LIMIT 1`,
    [jobId],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * The newest run of a job that finished with results. The job's report ranks the resumes of this
 * run (the ones just uploaded); everyone ever screened for the job lives in the talent pool.
 */
export async function getLatestDoneRunId(db: Queryable, jobId: string): Promise<string | null> {
  const res = await db.query<{ id: string }>(
    `SELECT id FROM screening_runs
      WHERE job_description_id = $1 AND status = 'done'
      ORDER BY created_at DESC
      LIMIT 1`,
    [jobId],
  );
  return res.rows[0]?.id ?? null;
}

export async function getRun(db: Queryable, id: string): Promise<RunSummary | null> {
  const run = await db.query<{
    id: string;
    job_description_id: string | null;
    status: RunStatus;
    total: number;
    completed: number;
    failed: number;
    error: string | null;
    provider: string;
    extract_model: string;
    judge_model: string;
    embedding_model: string;
    started_at: Date | null;
    finished_at: Date | null;
    created_at: Date;
    cost_usd: string | null;
  }>(
    `SELECT r.id, r.job_description_id, r.status, r.total, r.completed, r.failed, r.error,
            r.provider, r.extract_model, r.judge_model, r.embedding_model,
            r.started_at, r.finished_at, r.created_at,
            (SELECT COALESCE(SUM(u.cost_usd), 0) FROM llm_usage u WHERE u.run_id = r.id) AS cost_usd
       FROM screening_runs r WHERE r.id = $1`,
    [id],
  );
  const r = run.rows[0];
  if (!r) return null;

  const files = await db.query<{
    id: string;
    file_name: string;
    status: RunFileStatus;
    error: string | null;
    application_id: string | null;
  }>(
    `SELECT id, file_name, status, error, application_id
       FROM run_files WHERE run_id = $1 ORDER BY created_at, id`,
    [id],
  );

  return {
    id: r.id,
    jobDescriptionId: r.job_description_id,
    status: r.status,
    total: r.total,
    completed: r.completed,
    failed: r.failed,
    error: r.error,
    provider: r.provider,
    extractModel: r.extract_model,
    judgeModel: r.judge_model,
    embeddingModel: r.embedding_model,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    createdAt: r.created_at,
    costUsd: Number(r.cost_usd ?? 0),
    files: files.rows.map((f) => ({
      id: f.id,
      fileName: f.file_name,
      status: f.status,
      error: f.error,
      applicationId: f.application_id,
    })),
  };
}
