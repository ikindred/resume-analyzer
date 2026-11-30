import type { ResumeAnalysis } from "@/lib/analyzeResume";
import type { Queryable } from "@/lib/records/db";
import { maskEmail, maskPhone } from "@/lib/records/mask";
import type { ApplicationStatus, PatchApplicationInput } from "@/lib/schemas/applications";

/** Narrative + v1 screening result kept in `applications.summary` until Phase 4's criterion_scores. */
export interface ApplicationSummary {
  strengths: string;
  concerns: string;
  goodThings: string[];
  badThings: string[];
  recommendation: string;
  fitScore: number;
  criteriaRatings: ResumeAnalysis["criteriaRatings"];
}

export function buildApplicationSummary(analysis: ResumeAnalysis): ApplicationSummary {
  return {
    strengths: analysis.assessment?.strengths ?? "",
    concerns: analysis.assessment?.concerns ?? "",
    goodThings: analysis.goodThings ?? [],
    badThings: analysis.badThings ?? [],
    recommendation: analysis.recommendation,
    fitScore: analysis.assessment?.fitScore ?? 0,
    criteriaRatings: analysis.criteriaRatings ?? [],
  };
}

export interface NewApplication {
  candidateId: string;
  jobDescriptionId: string;
  resumeId: string | null;
  rankScore: number | null;
  /** v1 `ApplicationSummary` (backfill) or the pipeline's narrative + gates object. */
  summary: object | null;
  /** The screening run that produced this score; an existing `run_id` is kept when omitted. */
  runId?: string | null;
  /** A must-have rated <= 2 or a failed facts gate (see `lib/scoring/rankScore.ts`). */
  gated?: boolean;
  /** Requirements version the scores were judged against; an existing value is kept when omitted. */
  requirementsVersion?: number | null;
}

/**
 * One application per (candidate, job). Re-screening refreshes the score, summary and resume
 * but never touches `status` or `recruiter_rating`: those are the recruiter's decisions.
 */
export async function upsertApplication(
  db: Queryable,
  input: NewApplication,
): Promise<{ id: string }> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO applications
       (candidate_id, job_description_id, resume_id, rank_score, summary, run_id, gated,
        requirements_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (candidate_id, job_description_id) DO UPDATE SET
       resume_id = EXCLUDED.resume_id,
       rank_score = EXCLUDED.rank_score,
       summary = EXCLUDED.summary,
       run_id = COALESCE(EXCLUDED.run_id, applications.run_id),
       gated = EXCLUDED.gated,
       requirements_version = COALESCE(EXCLUDED.requirements_version, applications.requirements_version),
       updated_at = now()
     RETURNING id`,
    [
      input.candidateId,
      input.jobDescriptionId,
      input.resumeId,
      input.rankScore,
      input.summary,
      input.runId ?? null,
      input.gated ?? false,
      input.requirementsVersion ?? null,
    ],
  );
  return { id: res.rows[0].id };
}

/**
 * Creates (or re-links to the current run) the application row BEFORE judging, so every model call
 * of the run carries an `application_id`. Scores and summary of an earlier screening are kept
 * until `upsertApplication` replaces them at the end.
 */
export async function ensureApplication(
  db: Queryable,
  input: {
    candidateId: string;
    jobDescriptionId: string;
    resumeId: string | null;
    runId: string;
    /** `upload` (default) or `talent_pool`. Only used when the row is created; never overwritten. */
    source?: "upload" | "talent_pool";
  },
): Promise<{ id: string }> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO applications (candidate_id, job_description_id, resume_id, run_id, source)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (candidate_id, job_description_id) DO UPDATE SET
       resume_id = EXCLUDED.resume_id,
       run_id = EXCLUDED.run_id,
       updated_at = now()
     RETURNING id`,
    [input.candidateId, input.jobDescriptionId, input.resumeId, input.runId, input.source ?? "upload"],
  );
  return { id: res.rows[0].id };
}

export interface ApplicationRow {
  id: string;
  candidateId: string;
  jobDescriptionId: string;
  status: ApplicationStatus;
  rankScore: number | null;
  gated: boolean;
  recruiterRating: number | null;
  updatedAt: Date;
}

/** Only the provided fields change; `recruiterRating: null` clears the rating. Null if not found. */
export async function updateApplication(
  db: Queryable,
  id: string,
  patch: PatchApplicationInput,
): Promise<ApplicationRow | null> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  if (patch.status !== undefined) {
    values.push(patch.status);
    sets.push(`status = $${values.length}`);
  }
  if (patch.recruiterRating !== undefined) {
    values.push(patch.recruiterRating);
    sets.push(`recruiter_rating = $${values.length}`);
  }
  if (sets.length === 0) return null;

  const res = await db.query<{
    id: string;
    candidate_id: string;
    job_description_id: string;
    status: ApplicationStatus;
    rank_score: number | null;
    gated: boolean;
    recruiter_rating: number | null;
    updated_at: Date;
  }>(
    `UPDATE applications SET ${sets.join(", ")}, updated_at = now()
     WHERE id = $1
     RETURNING id, candidate_id, job_description_id, status, rank_score, gated,
               recruiter_rating, updated_at`,
    values,
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    candidateId: r.candidate_id,
    jobDescriptionId: r.job_description_id,
    status: r.status,
    rankScore: r.rank_score,
    gated: r.gated,
    recruiterRating: r.recruiter_rating,
    updatedAt: r.updated_at,
  };
}

export interface ApplicationListItem {
  id: string;
  candidateId: string;
  fullName: string;
  /** Masked: list endpoints never return full contact details. */
  email: string;
  phone: string;
  status: ApplicationStatus;
  rankScore: number | null;
  gated: boolean;
  recruiterRating: number | null;
  source: string;
  createdAt: Date;
}

const LIST_LIMIT = 200;

/** Applications for one job, best first (non-gated, then score). Contact is masked. */
export async function listApplications(
  db: Queryable,
  jobDescriptionId: string,
): Promise<ApplicationListItem[]> {
  const res = await db.query<{
    id: string;
    candidate_id: string;
    full_name: string | null;
    email: string | null;
    phone: string | null;
    status: ApplicationStatus;
    rank_score: number | null;
    gated: boolean;
    recruiter_rating: number | null;
    source: string;
    created_at: Date;
  }>(
    `SELECT a.id, a.candidate_id, c.full_name, c.email, c.phone, a.status, a.rank_score,
            a.gated, a.recruiter_rating, a.source, a.created_at
     FROM applications a JOIN candidates c ON c.id = a.candidate_id
     WHERE a.job_description_id = $1
     ORDER BY a.gated, a.rank_score DESC NULLS LAST, a.created_at
     LIMIT ${LIST_LIMIT}`,
    [jobDescriptionId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    candidateId: r.candidate_id,
    fullName: r.full_name ?? "",
    email: maskEmail(r.email),
    phone: maskPhone(r.phone),
    status: r.status,
    rankScore: r.rank_score,
    gated: r.gated,
    recruiterRating: r.recruiter_rating,
    source: r.source,
    createdAt: r.created_at,
  }));
}
