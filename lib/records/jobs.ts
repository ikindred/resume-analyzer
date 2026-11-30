/**
 * Jobs module records (PLAN §7). A job owns its requirement rows, versioned: an edit that changes
 * them writes a NEW version and keeps the old rows (old criterion_scores still point at them), and
 * applications scored on an older version are "stale" until re-scored. Writes are short fixed
 * transactions (the dev DB is ~450 ms per round trip).
 */
import type { Pool } from "pg";
import { parseHrCriteriaJson, type HrCriteria } from "@/lib/hrCriteria";
import { embedJobRequirements, insertRequirementVersion } from "@/lib/rag/jobRequirements";
import type { RequirementDraft, RequirementKind } from "@/lib/rag/requirements";
import { withTransaction, type Queryable } from "@/lib/records/db";
import { SHORTLIST_MIN_SCORE } from "@/lib/records/shortlistStats";

const LIST_LIMIT = 200;

export type JobStatus = "open" | "closed" | "archived";

/** Why an application is stale: scored on a requirements version older than the job's. */
const STALE_SQL = "a.rank_score IS NOT NULL AND COALESCE(a.requirements_version, 1) < j.requirements_version";

export interface JobListItem {
  id: string;
  title: string;
  status: JobStatus;
  location: string | null;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  requirementsVersion: number;
  /** Requirements of the current version, by kind (`{ must: 4, nice: 3 }`). */
  kindCounts: Partial<Record<RequirementKind, number>>;
  requirementCount: number;
  applicants: number;
  stale: number;
  screened: number;
  passed: number;
  gated: number;
  shortlisted: number;
  lastScreenedAt: Date | null;
}

interface JobListRow {
  id: string;
  title: string | null;
  status: JobStatus;
  location: string | null;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  requirements_version: number;
  kind_counts: Partial<Record<RequirementKind, number>> | null;
  applicants: number;
  stale: number;
  screened: number;
  passed: number;
  gated: number;
  shortlisted: number;
  last_screened: Date | null;
}

const titleOf = (title: string | null): string => title?.trim() || "Untitled job";

/** One query for the whole Jobs screen (tabs filter client-side); every status, counts included. */
export async function listJobs(db: Queryable): Promise<JobListItem[]> {
  const res = await db.query<JobListRow>(
    `SELECT j.id, j.title, j.status, j.location, j.created_at, j.updated_at, j.archived_at,
            j.requirements_version,
            (SELECT COALESCE(jsonb_object_agg(k.kind, k.n), '{}'::jsonb)
               FROM (SELECT r.kind, count(*)::int AS n FROM job_requirements r
                      WHERE r.job_description_id = j.id AND r.version = j.requirements_version
                      GROUP BY r.kind) k) AS kind_counts,
            count(a.id)::int AS applicants,
            count(a.id) FILTER (WHERE ${STALE_SQL})::int AS stale,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL)::int AS screened,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL AND NOT a.gated)::int AS passed,
            count(a.id) FILTER (WHERE a.rank_score IS NOT NULL AND a.gated)::int AS gated,
            count(a.id) FILTER (WHERE a.rank_score >= ${SHORTLIST_MIN_SCORE} AND NOT a.gated)::int AS shortlisted,
            max(a.updated_at) FILTER (WHERE a.rank_score IS NOT NULL) AS last_screened
       FROM job_descriptions j
       LEFT JOIN applications a ON a.job_description_id = j.id
      GROUP BY j.id
      ORDER BY j.updated_at DESC, j.created_at DESC
      LIMIT ${LIST_LIMIT}`,
  );
  return res.rows.map((r) => {
    const kindCounts = r.kind_counts ?? {};
    return {
      id: r.id,
      title: titleOf(r.title),
      status: r.status,
      location: r.location,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      archivedAt: r.archived_at,
      requirementsVersion: r.requirements_version,
      kindCounts,
      requirementCount: Object.values(kindCounts).reduce((sum, n) => sum + (n ?? 0), 0),
      applicants: r.applicants,
      stale: r.stale,
      screened: r.screened,
      passed: r.passed,
      gated: r.gated,
      shortlisted: r.shortlisted,
      lastScreenedAt: r.last_screened,
    };
  });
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
  status: JobStatus;
  location: string | null;
  createdAt: Date;
  archivedAt: Date | null;
  requirementsVersion: number;
  /** Screened applications scored on an older requirements version (shown as "N scores are stale"). */
  staleCount: number;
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
    status: JobStatus;
    location: string | null;
    created_at: Date;
    archived_at: Date | null;
    requirements_version: number;
    stale: number;
    criteria: unknown;
  }>(
    `SELECT j.id, j.title, j.jd_text, j.status, j.location, j.created_at, j.archived_at,
            j.requirements_version, j.criteria,
            (SELECT count(*)::int FROM applications a
              WHERE a.job_description_id = j.id AND ${STALE_SQL}) AS stale
       FROM job_descriptions j WHERE j.id = $1`,
    [jobId],
  );
  const row = job.rows[0];
  if (!row) return null;

  // Independent reads: run together (each is a network round trip).
  const [cost, run, last] = await Promise.all([
    db.query<{ cost: string | null; unpriced: number }>(
      `SELECT COALESCE(sum(u.cost_usd), 0) AS cost,
              count(*) FILTER (WHERE u.cost_usd IS NULL)::int AS unpriced
         FROM llm_usage u JOIN screening_runs r ON r.id = u.run_id
        WHERE r.job_description_id = $1`,
      [jobId],
    ),
    db.query<{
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
    ),
    db.query<{ last_screened: Date | null }>(
      `SELECT max(updated_at) AS last_screened
         FROM applications WHERE job_description_id = $1 AND rank_score IS NOT NULL`,
      [jobId],
    ),
  ]);

  const r = run.rows[0];
  return {
    id: row.id,
    title: titleOf(row.title),
    jdText: row.jd_text ?? "",
    status: row.status,
    location: row.location,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
    requirementsVersion: row.requirements_version,
    staleCount: row.stale,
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

interface RequirementDbRow {
  id: string;
  ordinal: number;
  kind: RequirementKind;
  label: string;
  weight: number;
  min_value: number | null;
}

const toRequirementRow = (r: RequirementDbRow): JobRequirementRow => ({
  id: r.id,
  ordinal: r.ordinal,
  kind: r.kind,
  label: r.label,
  weight: r.weight,
  minValue: r.min_value,
});

/** A job's requirement rows of the CURRENT version, in order. */
export async function getJobRequirements(
  db: Queryable,
  jobId: string,
): Promise<JobRequirementRow[]> {
  const res = await db.query<RequirementDbRow>(
    `SELECT r.id, r.ordinal, r.kind, r.label, r.weight, r.min_value
       FROM job_requirements r
       JOIN job_descriptions j ON j.id = r.job_description_id AND r.version = j.requirements_version
      WHERE r.job_description_id = $1
      ORDER BY r.ordinal`,
    [jobId],
  );
  return res.rows.map(toRequirementRow);
}

export interface JobDetail {
  id: string;
  title: string;
  jdText: string;
  status: JobStatus;
  location: string | null;
  requirementsVersion: number;
  criteria: HrCriteria;
  requirements: JobRequirementRow[];
}

/** Everything the editor needs for one job (two parallel reads). */
export async function getJobDetail(db: Queryable, jobId: string): Promise<JobDetail | null> {
  const [job, requirements] = await Promise.all([
    db.query<{
      id: string;
      title: string | null;
      jd_text: string | null;
      status: JobStatus;
      location: string | null;
      requirements_version: number;
      criteria: unknown;
    }>(
      `SELECT id, title, jd_text, status, location, requirements_version, criteria
         FROM job_descriptions WHERE id = $1`,
      [jobId],
    ),
    getJobRequirements(db, jobId),
  ]);
  const row = job.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    title: row.title ?? "",
    jdText: row.jd_text ?? "",
    status: row.status,
    location: row.location,
    requirementsVersion: row.requirements_version,
    criteria: parseHrCriteriaJson(JSON.stringify(row.criteria)),
    requirements,
  };
}

export interface ScreenJob {
  id: string;
  title: string;
  location: string | null;
  requirementsVersion: number;
  requirements: JobRequirementRow[];
}

/** Open jobs with their current requirements, in one query (the Screen resumes picker). */
export async function listOpenJobsForScreen(db: Queryable): Promise<ScreenJob[]> {
  const res = await db.query<{
    id: string;
    title: string | null;
    location: string | null;
    requirements_version: number;
    requirements: JobRequirementRow[];
  }>(
    `SELECT j.id, j.title, j.location, j.requirements_version,
            COALESCE(json_agg(json_build_object(
              'id', r.id, 'ordinal', r.ordinal, 'kind', r.kind, 'label', r.label,
              'weight', r.weight, 'minValue', r.min_value) ORDER BY r.ordinal)
              FILTER (WHERE r.id IS NOT NULL), '[]'::json) AS requirements
       FROM job_descriptions j
       LEFT JOIN job_requirements r
              ON r.job_description_id = j.id AND r.version = j.requirements_version
      WHERE j.status = 'open'
      GROUP BY j.id
      ORDER BY j.updated_at DESC
      LIMIT ${LIST_LIMIT}`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    title: titleOf(r.title),
    location: r.location,
    requirementsVersion: r.requirements_version,
    requirements: r.requirements,
  }));
}

export interface NewRequirement {
  kind: RequirementKind;
  label: string;
  weight: number;
  /** Only for kind = 'yoe'. */
  minValue?: number | null;
}

function toDrafts(requirements: ReadonlyArray<NewRequirement>): RequirementDraft[] {
  return requirements.map((r, index) => ({
    ordinal: index + 1,
    kind: r.kind,
    label: r.label.trim(),
    weight: r.weight,
    minValue: r.kind === "yoe" ? (r.minValue ?? null) : null,
  }));
}

type ComparableRequirement = Pick<RequirementDraft, "kind" | "label" | "weight" | "minValue">;

/**
 * True when the submitted rows equal the stored ones in order, kind, label, weight and minimum.
 * An edit that only touches the title, JD, location or status must not bump the version.
 */
export function sameRequirements(
  current: ReadonlyArray<ComparableRequirement>,
  next: ReadonlyArray<ComparableRequirement>,
): boolean {
  return (
    current.length === next.length &&
    current.every((c, i) => {
      const n = next[i];
      return c.kind === n.kind && c.label === n.label && c.weight === n.weight && c.minValue === n.minValue;
    })
  );
}

export interface NewJob {
  title: string;
  jobDescription: string;
  location?: string | null;
  status?: Exclude<JobStatus, "archived">;
  /** Kept on the job: facts gates (max companies, max gap) are read from it by the pipeline. */
  criteria: HrCriteria;
  requirements: ReadonlyArray<NewRequirement>;
}

/** Embeds the current version's labels; the rows always land, a failure is logged (`npm run reindex -- --missing`). */
async function embedBestEffort(pool: Pool, jobId: string): Promise<boolean> {
  try {
    await embedJobRequirements(pool, jobId);
    return true;
  } catch (err) {
    console.error("[jobs] requirement embedding failed", jobId, err);
    return false;
  }
}

/** Job + requirements v1 in one transaction, then embeds the labels. */
export async function createJob(pool: Pool, input: NewJob): Promise<{ id: string; embedded: boolean }> {
  const drafts = toDrafts(input.requirements);
  const id = await withTransaction(pool, async (db) => {
    const saved = await db.query<{ id: string }>(
      `INSERT INTO job_descriptions (title, jd_text, criteria, location, status)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.title.trim(), input.jobDescription, input.criteria, input.location?.trim() || null, input.status ?? "open"],
    );
    const jobId = saved.rows[0].id;
    await insertRequirementVersion(db, jobId, 1, drafts);
    return jobId;
  });
  return { id, embedded: await embedBestEffort(pool, id) };
}

export interface JobPatch {
  title?: string;
  jobDescription?: string;
  location?: string | null;
  /** Setting it on an archived job restores it. */
  status?: Exclude<JobStatus, "archived">;
  criteria?: HrCriteria;
  requirements?: ReadonlyArray<NewRequirement>;
}

export type UpdateJobResult =
  | { ok: true; requirementsVersion: number; bumped: boolean; embedded: boolean }
  | { ok: false; reason: "not_found" };

/**
 * Applies a patch. If `requirements` differ from the current version, bumps `requirements_version`
 * and inserts the new rows (old rows stay); unchanged labels inherit their embedding. One read
 * (locking the job) + update + insert inside the transaction: 5 round trips with BEGIN/COMMIT.
 */
export async function updateJob(pool: Pool, jobId: string, patch: JobPatch): Promise<UpdateJobResult> {
  const drafts = patch.requirements ? toDrafts(patch.requirements) : null;

  const out = await withTransaction(pool, async (db) => {
    const head = await db.query<{
      requirements_version: number;
      requirements: ComparableRequirement[];
    }>(
      `SELECT j.requirements_version,
              (SELECT COALESCE(json_agg(json_build_object(
                        'kind', r.kind, 'label', r.label, 'weight', r.weight, 'minValue', r.min_value)
                        ORDER BY r.ordinal), '[]'::json)
                 FROM job_requirements r
                WHERE r.job_description_id = j.id AND r.version = j.requirements_version) AS requirements
         FROM job_descriptions j WHERE j.id = $1 FOR UPDATE OF j`,
      [jobId],
    );
    const row = head.rows[0];
    if (!row) return null;

    const bumped = drafts !== null && !sameRequirements(row.requirements, drafts);
    const version = bumped ? row.requirements_version + 1 : row.requirements_version;

    const sets = ["updated_at = now()"];
    const values: unknown[] = [jobId];
    const set = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    if (patch.title !== undefined) set("title", patch.title.trim());
    if (patch.jobDescription !== undefined) set("jd_text", patch.jobDescription);
    if (patch.location !== undefined) set("location", patch.location?.trim() || null);
    if (patch.criteria !== undefined) set("criteria", patch.criteria);
    if (patch.status !== undefined) {
      set("status", patch.status);
      sets.push("archived_at = NULL");
    }
    if (bumped) set("requirements_version", version);
    await db.query(`UPDATE job_descriptions SET ${sets.join(", ")} WHERE id = $1`, values);

    if (bumped && drafts) {
      await insertRequirementVersion(db, jobId, version, drafts, row.requirements_version);
    }
    return { version, bumped };
  });

  if (!out) return { ok: false, reason: "not_found" };
  const embedded = out.bumped ? await embedBestEffort(pool, jobId) : true;
  return { ok: true, requirementsVersion: out.version, bumped: out.bumped, embedded };
}

export type DeleteJobResult =
  | { ok: true; action: "archived" | "deleted" }
  | { ok: false; reason: "not_found" };

const JOB_DELETE_REASON = "job_deleted";

/**
 * Applicants exist: archive (hidden from the default Jobs tab and the screening picker; the
 * shortlist stays). None: hard delete, cascading its requirements. Either way one `deletion_log`
 * row of ids and counts; deleting an already archived job again is a no-op.
 */
export async function deleteJob(pool: Pool, jobId: string): Promise<DeleteJobResult> {
  return withTransaction(pool, async (db): Promise<DeleteJobResult> => {
    const head = await db.query<{ status: JobStatus; applications: number; requirements: number }>(
      `SELECT j.status,
              (SELECT count(*)::int FROM applications a WHERE a.job_description_id = j.id) AS applications,
              (SELECT count(*)::int FROM job_requirements r WHERE r.job_description_id = j.id) AS requirements
         FROM job_descriptions j WHERE j.id = $1 FOR UPDATE OF j`,
      [jobId],
    );
    const row = head.rows[0];
    if (!row) return { ok: false, reason: "not_found" };

    const counts = JSON.stringify({ applications: row.applications, requirements: row.requirements });
    if (row.applications > 0) {
      if (row.status !== "archived") {
        await db.query(
          `WITH u AS (
             UPDATE job_descriptions
                SET status = 'archived', archived_at = now(), updated_at = now()
              WHERE id = $1 RETURNING id)
           INSERT INTO deletion_log (entity, entity_id, action, reason, counts)
           SELECT 'job', id, 'archived', '${JOB_DELETE_REASON}', $2::jsonb FROM u`,
          [jobId, counts],
        );
      }
      return { ok: true, action: "archived" };
    }

    await db.query(
      `WITH d AS (DELETE FROM job_descriptions WHERE id = $1 RETURNING id)
       INSERT INTO deletion_log (entity, entity_id, action, reason, counts)
       SELECT 'job', id, 'deleted', '${JOB_DELETE_REASON}', $2::jsonb FROM d`,
      [jobId, counts],
    );
    return { ok: true, action: "deleted" };
  });
}
