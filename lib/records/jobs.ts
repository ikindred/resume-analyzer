/**
 * Jobs for the Jobs list and the job header. `createJob` stores the recruiter's edited requirement
 * rows (kind, label, weight) instead of exploding the criteria with default weights.
 */
import type { Pool } from "pg";
import { parseHrCriteriaJson, type HrCriteria } from "@/lib/hrCriteria";
import { embedJobRequirements, replaceJobRequirements } from "@/lib/rag/jobRequirements";
import type { RequirementDraft, RequirementKind } from "@/lib/rag/requirements";
import { withTransaction, type Queryable } from "@/lib/records/db";
import { SHORTLIST_MIN_SCORE } from "@/lib/records/shortlistStats";

const LIST_LIMIT = 100;

export interface JobListItem {
  id: string;
  title: string;
  status: string;
  location: string | null;
  createdAt: Date;
  screened: number;
  passed: number;
  gated: number;
  shortlisted: number;
  lastScreenedAt: Date | null;
}

interface JobListRow {
  id: string;
  title: string | null;
  status: string;
  location: string | null;
  created_at: Date;
  screened: number;
  passed: number;
  gated: number;
  shortlisted: number;
  last_screened: Date | null;
}

const titleOf = (title: string | null): string => title?.trim() || "Untitled job";

export async function listJobs(db: Queryable): Promise<JobListItem[]> {
  const res = await db.query<JobListRow>(
    `SELECT j.id, j.title, j.status, j.location, j.created_at,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL)::int AS screened,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL AND NOT a.gated)::int AS passed,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL AND a.gated)::int AS gated,
            count(a.id) FILTER (WHERE a.rank_score >= ${SHORTLIST_MIN_SCORE} AND NOT a.gated)::int AS shortlisted,
            max(a.updated_at) FILTER (WHERE a.rank_score IS NOT NULL) AS last_screened
       FROM job_descriptions j
       LEFT JOIN applications a ON a.job_description_id = j.id
      GROUP BY j.id
      ORDER BY COALESCE(max(a.updated_at) FILTER (WHERE a.rank_score IS NOT NULL), j.created_at) DESC
      LIMIT ${LIST_LIMIT}`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    title: titleOf(r.title),
    status: r.status,
    location: r.location,
    createdAt: r.created_at,
    screened: r.screened,
    passed: r.passed,
    gated: r.gated,
    shortlisted: r.shortlisted,
    lastScreenedAt: r.last_screened,
  }));
}

export interface JobRunInfo {
  id: string;
  status: string;
  total: number;
  completed: number;
  failed: number;
  createdAt: Date;
}

export interface JobOverview {
  id: string;
  title: string;
  jdText: string;
  status: string;
  location: string | null;
  createdAt: Date;
  criteria: HrCriteria;
  /** Sum of `llm_usage.cost_usd` over every run of this job (unpriced calls count as 0). */
  costUsd: number;
  unpricedCalls: number;
  lastRun: JobRunInfo | null;
  lastScreenedAt: Date | null;
}

export async function getJobOverview(db: Queryable, jobId: string): Promise<JobOverview | null> {
  const job = await db.query<{
    id: string;
    title: string | null;
    jd_text: string | null;
    status: string;
    location: string | null;
    created_at: Date;
    criteria: unknown;
  }>(
    `SELECT id, title, jd_text, status, location, created_at, criteria
       FROM job_descriptions WHERE id = $1`,
    [jobId],
  );
  const row = job.rows[0];
  if (!row) return null;

  const cost = await db.query<{ cost: string | null; unpriced: number }>(
    `SELECT COALESCE(sum(u.cost_usd), 0) AS cost,
            count(*) FILTER (WHERE u.cost_usd IS NULL)::int AS unpriced
       FROM llm_usage u JOIN screening_runs r ON r.id = u.run_id
      WHERE r.job_description_id = $1`,
    [jobId],
  );
  const run = await db.query<{
    id: string;
    status: string;
    total: number;
    completed: number;
    failed: number;
    created_at: Date;
  }>(
    `SELECT id, status, total, completed, failed, created_at
       FROM screening_runs WHERE job_description_id = $1
      ORDER BY created_at DESC LIMIT 1`,
    [jobId],
  );
  const last = await db.query<{ last_screened: Date | null }>(
    `SELECT max(updated_at) AS last_screened
       FROM applications WHERE job_description_id = $1 AND rank_score IS NOT NULL`,
    [jobId],
  );

  const r = run.rows[0];
  return {
    id: row.id,
    title: titleOf(row.title),
    jdText: row.jd_text ?? "",
    status: row.status,
    location: row.location,
    createdAt: row.created_at,
    criteria: parseHrCriteriaJson(JSON.stringify(row.criteria)),
    costUsd: Number(cost.rows[0]?.cost ?? 0),
    unpricedCalls: cost.rows[0]?.unpriced ?? 0,
    lastRun: r
      ? {
          id: r.id,
          status: r.status,
          total: r.total,
          completed: r.completed,
          failed: r.failed,
          createdAt: r.created_at,
        }
      : null,
    lastScreenedAt: last.rows[0]?.last_screened ?? null,
  };
}

export interface JobRequirementRow {
  id: string;
  ordinal: number;
  kind: RequirementKind;
  label: string;
  weight: number;
  minValue: number | null;
}

/** A job's requirement rows in order (used to clone a job into a new version). */
export async function getJobRequirements(
  db: Queryable,
  jobId: string,
): Promise<JobRequirementRow[]> {
  const res = await db.query<{
    id: string;
    ordinal: number;
    kind: RequirementKind;
    label: string;
    weight: number;
    min_value: number | null;
  }>(
    `SELECT id, ordinal, kind, label, weight, min_value
       FROM job_requirements WHERE job_description_id = $1 ORDER BY ordinal`,
    [jobId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    ordinal: r.ordinal,
    kind: r.kind,
    label: r.label,
    weight: r.weight,
    minValue: r.min_value,
  }));
}

export interface NewRequirement {
  kind: RequirementKind;
  label: string;
  weight: number;
  /** Only for kind = 'yoe'. */
  minValue?: number | null;
}

export interface NewJob {
  title?: string;
  jobDescription: string;
  /** Kept on the job: facts gates (max companies, max gap) are read from it by the pipeline. */
  criteria: HrCriteria;
  requirements: ReadonlyArray<NewRequirement>;
}

/**
 * Saves the job and its requirement rows in one transaction, then embeds the labels. The rows
 * always land; an embedding failure is logged and `npm run reindex -- --missing` fills it later.
 */
export async function createJob(
  pool: Pool,
  input: NewJob,
): Promise<{ id: string; embedded: boolean }> {
  const drafts: RequirementDraft[] = input.requirements.map((r, index) => ({
    ordinal: index + 1,
    kind: r.kind,
    label: r.label.trim(),
    weight: r.weight,
    minValue: r.kind === "yoe" ? (r.minValue ?? null) : null,
  }));

  const id = await withTransaction(pool, async (db) => {
    const saved = await db.query<{ id: string }>(
      "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ($1, $2, $3) RETURNING id",
      [input.title?.trim() || null, input.jobDescription, input.criteria],
    );
    const jobId = saved.rows[0].id;
    await replaceJobRequirements(db, jobId, drafts);
    return jobId;
  });

  try {
    await embedJobRequirements(pool, id);
    return { id, embedded: true };
  } catch (err) {
    console.error("[jobs] requirement embedding failed", id, err);
    return { id, embedded: false };
  }
}
