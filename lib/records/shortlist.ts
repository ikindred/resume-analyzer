/**
 * Ranked applications for one job (GET /api/jobs/:id/shortlist). The order is computed here in TS
 * with `compareRanked`, never by an LLM; contact details are masked on list reads.
 */
import type { Queryable } from "@/lib/records/db";
import { maskEmail, maskPhone } from "@/lib/records/mask";
import { compareRanked, mustHaveAverage } from "@/lib/scoring/rankScore";
import {
  compareReport,
  recommend,
  type AiFit,
  type Lacking,
  type Recommendation,
} from "@/lib/scoring/recommendation";
import { readFit, readGates } from "@/lib/screening/summaryView";

/** A requirement rated at least this is "met" (a must-have rated <= 2 gates the candidate). */
export const MUST_MET_RATING = 3;
const SHORTLIST_LIMIT = 500;

export interface ShortlistRequirement {
  id: string;
  ordinal: number;
  label: string;
  kind: string;
  weight: number;
  /** Requirements version this row belongs to. */
  version: number;
  /** Screened applications that rated this requirement >= MUST_MET_RATING. */
  metCount: number;
}

export interface ShortlistCriterion {
  requirementId: string;
  rating: number;
  confidence: number | null;
  evidenceChunkIds: number[];
  rationale: string | null;
}

/** Parsed-date facts stored on the resume (`computeFacts`); null when a date could not be parsed. */
export interface ItemFacts {
  totalYears: number | null;
  companyCount: number | null;
  longestGapMonths: number | null;
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function readFacts(raw: unknown): ItemFacts {
  const facts = (raw ?? {}) as Record<string, unknown>;
  return {
    totalYears: numberOrNull(facts.totalYears),
    companyCount: numberOrNull(facts.companyCount),
    longestGapMonths: numberOrNull(facts.longestGapMonths),
  };
}

export interface ShortlistItem {
  rank: number;
  applicationId: string;
  candidateId: string;
  resumeId: string | null;
  fullName: string;
  /** Masked. */
  email: string;
  /** Masked. */
  phone: string;
  fileName: string;
  /** Most recent job title on the resume (first experience entry); empty when unknown. */
  latestTitle: string;
  status: string;
  rankScore: number;
  gated: boolean;
  recruiterRating: number | null;
  source: string;
  createdAt: Date;
  totalYears: number | null;
  facts: ItemFacts;
  mustHaveAvg: number | null;
  mustMet: number;
  /** Must-haves of the requirements version this application was scored on. */
  mustTotal: number;
  /** Scored on a requirements version older than the job's: Re-score refreshes it. */
  stale: boolean;
  requirementsVersion: number;
  /** Position in the report: best recommendation first, then score (`compareReport`). */
  reportRank: number;
  /** Highly recommended / for interview / not for interview (`lib/scoring/recommendation.ts`). */
  recommendation: Recommendation;
  /** One line explaining the recommendation. */
  recommendationReason: string;
  /** Requirements rated 2 or lower, and failed facts gates: what the candidate is lacking. */
  lacking: Lacking;
  /** The model's overall fit read (stored with the summary); null for older screenings. */
  aiFit: AiFit | null;
  /** Narrative + gates written by the pipeline (or a v1 summary for legacy rows). */
  summary: unknown;
  /** Only with `detail`. */
  criteria?: ShortlistCriterion[];
  /** Resume body without contact info; only with `detail`. */
  body?: Record<string, unknown>;
}

export interface Shortlist {
  /** The job's current requirements version. */
  requirementsVersion: number;
  /** Rows of the current version. */
  requirements: ShortlistRequirement[];
  /** Rows of older versions, only when some application is still stale (their scores point at them). */
  olderRequirements: ShortlistRequirement[];
  /** Screened applications scored on an older version. */
  staleCount: number;
  items: ShortlistItem[];
}

export interface ShortlistOptions {
  /** Only applications screened by this run. */
  runId?: string;
  /** Ratings and resume body for every item. */
  detail?: boolean;
  /** Ratings and resume body for this application only (keeps a one-candidate page cheap). */
  detailFor?: string;
}

interface RequirementRow {
  id: string;
  ordinal: number;
  label: string;
  kind: string;
  weight: number;
  version: number;
  current_version: number;
}

function toShortlistRequirement(row: RequirementRow, metCount: number): ShortlistRequirement {
  return {
    id: row.id,
    ordinal: row.ordinal,
    label: row.label,
    kind: row.kind,
    weight: row.weight,
    version: row.version,
    metCount,
  };
}

interface ApplicationRow {
  id: string;
  candidate_id: string;
  resume_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  rank_score: number;
  gated: boolean;
  recruiter_rating: number | null;
  source: string;
  summary: unknown;
  requirements_version: number | null;
  created_at: Date;
  file_name: string | null;
  latest_title: string | null;
  facts: unknown;
  extracted: Record<string, unknown> | null;
}

interface ScoreRow {
  application_id: string;
  requirement_id: string;
  rating: number;
  confidence: number | null;
  evidence_chunk_ids: Array<string | number> | null;
  rationale: string | null;
}

export async function getShortlist(
  db: Queryable,
  jobId: string,
  options: ShortlistOptions = {},
): Promise<Shortlist> {
  // Every version's rows: an application scored before a requirement edit still points at old rows.
  const requirementsQuery = db.query<RequirementRow>(
    `SELECT r.id, r.ordinal, r.label, r.kind, r.weight, r.version,
            j.requirements_version AS current_version
       FROM job_requirements r JOIN job_descriptions j ON j.id = r.job_description_id
      WHERE r.job_description_id = $1
      ORDER BY r.version DESC, r.ordinal`,
    [jobId],
  );

  const params: unknown[] = [jobId];
  let runFilter = "";
  if (options.runId) {
    params.push(options.runId);
    // Membership in the run's files, not `a.run_id`: a re-screened applicant keeps the run that created them.
    runFilter = ` AND a.id IN (SELECT application_id FROM run_files
                               WHERE run_id = $2 AND application_id IS NOT NULL)`;
  }

  const scoreParams = params.slice();

  // The stored resume body is large: select it only for the items the caller asked detail for.
  let extractedColumn = "NULL::jsonb AS extracted";
  if (options.detail) {
    extractedColumn = "r.extracted";
  } else if (options.detailFor) {
    params.push(options.detailFor);
    extractedColumn = `CASE WHEN a.id = $${params.length} THEN r.extracted END AS extracted`;
  }

  // Applications without a score are in flight (created before judging) and stay out of the list.
  const appsQuery = db.query<ApplicationRow>(
    `SELECT a.id, a.candidate_id, a.resume_id, c.full_name, c.email, c.phone, a.status,
            a.rank_score, a.gated, a.recruiter_rating, a.source, a.summary, a.requirements_version, a.created_at,
            r.file_name, r.facts, r.extracted #>> '{experience,0,title}' AS latest_title,
            ${extractedColumn}
       FROM applications a
       JOIN candidates c ON c.id = a.candidate_id
       LEFT JOIN resumes r ON r.id = a.resume_id
      WHERE a.job_description_id = $1${runFilter} AND a.rank_score IS NOT NULL
      ORDER BY a.created_at, a.id
      LIMIT ${SHORTLIST_LIMIT}`,
    params,
  );

  const scoresQuery = db.query<ScoreRow>(
    `SELECT cs.application_id, cs.requirement_id, cs.rating, cs.confidence,
            cs.evidence_chunk_ids, cs.rationale
       FROM criterion_scores cs JOIN applications a ON a.id = cs.application_id
      WHERE a.job_description_id = $1${runFilter}`,
    scoreParams,
  );

  // Three independent reads: one round trip of latency instead of three.
  const [requirements, apps, scores] = await Promise.all([requirementsQuery, appsQuery, scoresQuery]);
  const currentVersion = requirements.rows[0]?.current_version ?? 1;
  const currentRequirements = requirements.rows.filter((r) => r.version === currentVersion);

  const requirementById = new Map<string, RequirementRow>();
  requirements.rows.forEach((r) => requirementById.set(r.id, r));
  const mustTotalByVersion = new Map<number, number>();
  requirements.rows.forEach((r) => {
    if (r.kind === "must") mustTotalByVersion.set(r.version, (mustTotalByVersion.get(r.version) ?? 0) + 1);
  });

  const criteriaByApp = new Map<string, ShortlistCriterion[]>();
  scores.rows.forEach((row) => {
    if (!requirementById.has(row.requirement_id)) return;
    const list = criteriaByApp.get(row.application_id) ?? [];
    list.push({
      requirementId: row.requirement_id,
      rating: row.rating,
      confidence: row.confidence,
      evidenceChunkIds: (row.evidence_chunk_ids ?? []).map(Number),
      rationale: row.rationale,
    });
    criteriaByApp.set(row.application_id, list);
  });

  const metCount = new Map<string, number>();

  const unranked = apps.rows.map((app) => {
    const criteria = (criteriaByApp.get(app.id) ?? []).slice().sort(
      (a, b) =>
        (requirementById.get(a.requirementId)?.ordinal ?? 0) -
        (requirementById.get(b.requirementId)?.ordinal ?? 0),
    );
    const scored = criteria.map((c) => ({
      rating: c.rating,
      weight: requirementById.get(c.requirementId)?.weight ?? 1,
      kind: requirementById.get(c.requirementId)?.kind ?? "",
    }));
    let mustMet = 0;
    criteria.forEach((c) => {
      if (c.rating < MUST_MET_RATING) return;
      metCount.set(c.requirementId, (metCount.get(c.requirementId) ?? 0) + 1);
      if (requirementById.get(c.requirementId)?.kind === "must") mustMet += 1;
    });
    const recommendation = recommend({
      score: app.rank_score,
      criteria: criteria.flatMap((c) => {
        const requirement = requirementById.get(c.requirementId);
        return requirement ? [{ label: requirement.label, kind: requirement.kind, rating: c.rating }] : [];
      }),
      factsFailed: readGates(app.summary).failed,
      aiFit: readFit(app.summary),
    });
    return {
      app,
      criteria,
      mustMet,
      mustHaveAvg: mustHaveAverage(scored),
      facts: readFacts(app.facts),
      recommendation,
    };
  });

  const ranked = unranked.slice().sort((a, b) =>
    compareRanked(
      { id: a.app.id, gated: a.app.gated, score: a.app.rank_score, mustHaveAvg: a.mustHaveAvg, createdAt: a.app.created_at },
      { id: b.app.id, gated: b.app.gated, score: b.app.rank_score, mustHaveAvg: b.mustHaveAvg, createdAt: b.app.created_at },
    ),
  );

  // The report orders by recommendation first; `rank` (gate first) stays for the pipeline views.
  const reportRankById = new Map(
    unranked
      .slice()
      .sort((a, b) =>
        compareReport(
          { id: a.app.id, tier: a.recommendation.tier, score: a.app.rank_score, mustHaveAvg: a.mustHaveAvg, createdAt: a.app.created_at },
          { id: b.app.id, tier: b.recommendation.tier, score: b.app.rank_score, mustHaveAvg: b.mustHaveAvg, createdAt: b.app.created_at },
        ),
      )
      .map((entry, index) => [entry.app.id, index + 1] as const),
  );

  const items: ShortlistItem[] = ranked.map((entry, index) => {
      const { app } = entry;
      const appVersion = app.requirements_version ?? 1;
      return {
        rank: index + 1,
        applicationId: app.id,
        candidateId: app.candidate_id,
        resumeId: app.resume_id,
        fullName: app.full_name ?? "",
        email: maskEmail(app.email),
        phone: maskPhone(app.phone),
        fileName: app.file_name ?? "",
        latestTitle: app.latest_title?.trim() ?? "",
        status: app.status,
        rankScore: app.rank_score,
        gated: app.gated,
        recruiterRating: app.recruiter_rating,
        source: app.source,
        createdAt: app.created_at,
        totalYears: entry.facts.totalYears,
        facts: entry.facts,
        mustHaveAvg: entry.mustHaveAvg,
        mustMet: entry.mustMet,
        mustTotal: mustTotalByVersion.get(appVersion) ?? 0,
        stale: appVersion < currentVersion,
        requirementsVersion: appVersion,
        reportRank: reportRankById.get(app.id) ?? index + 1,
        recommendation: entry.recommendation.tier,
        recommendationReason: entry.recommendation.reason,
        lacking: entry.recommendation.lacking,
        aiFit: readFit(app.summary),
        summary: app.summary,
        ...(options.detail || options.detailFor === app.id
          ? { criteria: entry.criteria, body: app.extracted ?? {} }
          : {}),
      };
  });

  const staleCount = items.filter((item) => item.stale).length;
  return {
    requirementsVersion: currentVersion,
    requirements: currentRequirements.map((r) => toShortlistRequirement(r, metCount.get(r.id) ?? 0)),
    olderRequirements:
      staleCount > 0
        ? requirements.rows.filter((r) => r.version < currentVersion).map((r) => toShortlistRequirement(r, 0))
        : [],
    staleCount,
    items,
  };
}
