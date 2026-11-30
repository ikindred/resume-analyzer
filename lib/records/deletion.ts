/**
 * Delete flows for applicant data (PLAN §7.4, RA 10173). Each one is a single transaction with a
 * fixed number of statements (the dev DB is ~450 ms per round trip) and ends with one
 * `deletion_log` row holding ids, file hashes and counts only: never a name, email or resume text.
 *
 * What is removed, and what deliberately is not:
 * - `llm_usage` rows stay (billing history) but lose their `application_id`, so nothing links them
 *   to the person any more. The column has no FK, so this is an explicit UPDATE.
 * - `run_files` rows are deleted explicitly: their FKs are ON DELETE SET NULL, and the file name can
 *   contain the applicant's name (a queued row may still hold the upload bytes).
 * - Backfilled resumes (`file_sha256 = 'legacy:<id>'`) have a v1 copy in `saved_candidates`
 *   (the full analysis JSON); it goes with them.
 * - Resumes, chunks, applications, criterion scores and interview questions go through FK cascades.
 */
import type { Pool } from "pg";
import { withTransaction, type Queryable } from "@/lib/records/db";

/** Fixed codes: a free-text reason could carry personal data into the log. */
export const DELETE_REASON_CANDIDATE = "recruiter_request";
export const DELETE_REASON_RESUME = "wrong_resume";

export interface DeletePreview {
  name: string;
  resumes: Array<{ id: string; fileName: string; uploadedAt: string }>;
  applications: number;
  /** Titles of the jobs the candidate applied to. */
  jobs: string[];
}

/** What the "Delete…" dialog shows before anything is removed (one query). Null when unknown. */
export async function getDeletePreview(db: Queryable, candidateId: string): Promise<DeletePreview | null> {
  const res = await db.query<{
    full_name: string | null;
    resumes: DeletePreview["resumes"];
    applications: number;
    jobs: Array<string | null>;
  }>(
    `SELECT c.full_name,
            COALESCE((SELECT json_agg(json_build_object(
                        'id', r.id, 'fileName', r.file_name, 'uploadedAt', r.created_at)
                        ORDER BY r.created_at)
                        FROM resumes r WHERE r.candidate_id = c.id), '[]'::json) AS resumes,
            (SELECT count(*)::int FROM applications a WHERE a.candidate_id = c.id) AS applications,
            COALESCE((SELECT json_agg(j.title ORDER BY j.title)
                        FROM applications a JOIN job_descriptions j ON j.id = a.job_description_id
                       WHERE a.candidate_id = c.id), '[]'::json) AS jobs
       FROM candidates c WHERE c.id = $1`,
    [candidateId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    name: row.full_name?.trim() ?? "",
    resumes: row.resumes,
    applications: row.applications,
    jobs: row.jobs.map((title) => title?.trim() || "Untitled job"),
  };
}

export interface DeletionCounts {
  resumes: number;
  chunks: number;
  applications: number;
  scores: number;
  questions: number;
}

export type DeleteOutcome = { ok: true; counts: DeletionCounts } | { ok: false; reason: "not_found" };

/**
 * Statement 2 of both flows: unlink billing rows, drop run files, drop the v1 copies. The two
 * predicates pick the applications and resumes in scope (`$1` is the candidate or the resume id).
 */
const cleanUpSql = (appsWhere: string, resumesWhere: string): string => `
  WITH apps AS (SELECT id FROM applications WHERE ${appsWhere}),
       res AS (SELECT id, file_sha256 FROM resumes WHERE ${resumesWhere}),
       unlinked AS (
         UPDATE llm_usage SET application_id = NULL
          WHERE application_id IN (SELECT id FROM apps) RETURNING 1),
       files AS (
         DELETE FROM run_files
          WHERE application_id IN (SELECT id FROM apps) OR resume_id IN (SELECT id FROM res)
          RETURNING 1),
       legacy AS (
         DELETE FROM saved_candidates
          WHERE id::text IN (SELECT substr(file_sha256, 8) FROM res WHERE file_sha256 LIKE 'legacy:%')
          RETURNING 1)
  SELECT (SELECT count(*) FROM unlinked) AS unlinked,
         (SELECT count(*) FROM files) AS files,
         (SELECT count(*) FROM legacy) AS legacy`;

const CANDIDATE_GATHER_SQL = `
  SELECT (SELECT count(*)::int FROM resumes WHERE candidate_id = $1) AS resumes,
         (SELECT count(*)::int FROM resume_chunks ch
            JOIN resumes r ON r.id = ch.resume_id WHERE r.candidate_id = $1) AS chunks,
         (SELECT count(*)::int FROM applications WHERE candidate_id = $1) AS applications,
         (SELECT count(*)::int FROM criterion_scores cs
            JOIN applications a ON a.id = cs.application_id WHERE a.candidate_id = $1) AS scores,
         (SELECT count(*)::int FROM interview_questions q
            JOIN applications a ON a.id = q.application_id WHERE a.candidate_id = $1) AS questions,
         (SELECT COALESCE(array_agg(file_sha256), '{}') FROM resumes WHERE candidate_id = $1) AS hashes
   WHERE EXISTS (SELECT 1 FROM candidates WHERE id = $1)`;

const RESUME_GATHER_SQL = `
  SELECT 1 AS resumes,
         (SELECT count(*)::int FROM resume_chunks WHERE resume_id = $1) AS chunks,
         (SELECT count(*)::int FROM applications WHERE resume_id = $1) AS applications,
         (SELECT count(*)::int FROM criterion_scores cs
            JOIN applications a ON a.id = cs.application_id WHERE a.resume_id = $1) AS scores,
         (SELECT count(*)::int FROM interview_questions q
            JOIN applications a ON a.id = q.application_id WHERE a.resume_id = $1) AS questions,
         r.file_sha256
    FROM resumes r WHERE r.id = $1`;

/**
 * Delete candidate: the person and everything hanging off them. Transaction: BEGIN, gather counts
 * and file hashes, clean up, delete + log, COMMIT.
 */
export async function deleteCandidate(pool: Pool, candidateId: string): Promise<DeleteOutcome> {
  return withTransaction(pool, async (db): Promise<DeleteOutcome> => {
    const gathered = await db.query<DeletionCounts & { hashes: string[] }>(CANDIDATE_GATHER_SQL, [candidateId]);
    const row = gathered.rows[0];
    if (!row) return { ok: false, reason: "not_found" };
    const { hashes, ...counts } = row;

    await db.query(cleanUpSql("candidate_id = $1", "candidate_id = $1"), [candidateId]);
    await db.query(
      `WITH d AS (DELETE FROM candidates WHERE id = $1 RETURNING id)
       INSERT INTO deletion_log (entity, entity_id, action, reason, counts)
       SELECT 'candidate', id, 'deleted', '${DELETE_REASON_CANDIDATE}', $2::jsonb FROM d`,
      [candidateId, JSON.stringify({ ...counts, fileHashes: hashes })],
    );
    return { ok: true, counts };
  });
}

/**
 * Delete this resume only (a wrong CV): the resume, its chunks, and the applications (with their
 * scores and questions) that were scored from it. The candidate stays. Afterwards the same file is
 * processed as new because its hash row is gone.
 */
export async function deleteResume(pool: Pool, resumeId: string): Promise<DeleteOutcome> {
  return withTransaction(pool, async (db): Promise<DeleteOutcome> => {
    const gathered = await db.query<DeletionCounts & { file_sha256: string }>(RESUME_GATHER_SQL, [resumeId]);
    const row = gathered.rows[0];
    if (!row) return { ok: false, reason: "not_found" };
    const { file_sha256: fileSha256, ...counts } = row;

    await db.query(cleanUpSql("resume_id = $1", "id = $1"), [resumeId]);
    await db.query("DELETE FROM applications WHERE resume_id = $1", [resumeId]);
    await db.query(
      `WITH d AS (DELETE FROM resumes WHERE id = $1 RETURNING id)
       INSERT INTO deletion_log (entity, entity_id, action, file_sha256, reason, counts)
       SELECT 'resume', id, 'deleted', $2, '${DELETE_REASON_RESUME}', $3::jsonb FROM d`,
      [resumeId, fileSha256, JSON.stringify(counts)],
    );
    return { ok: true, counts };
  });
}
