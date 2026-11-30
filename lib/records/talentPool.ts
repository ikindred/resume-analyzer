/**
 * Talent pool directory: every applicant still inside their retention window, with their latest
 * screened application. The semantic search (vectors + keywords) lives in `lib/talent/search.ts`
 * and reuses `getPoolProfiles` to turn candidate ids into the same cards as this plain list.
 */
import type { Queryable } from "@/lib/records/db";
import { readFacts } from "@/lib/records/shortlist";
import type { PoolCandidate } from "@/lib/talent/poolFilters";

const DIRECTORY_LIMIT = 100;
const MAX_SKILLS = 6;

interface PoolRow {
  candidate_id: string;
  full_name: string | null;
  application_id: string | null;
  job_description_id: string | null;
  status: string | null;
  rank_score: number | null;
  last_screened: Date | null;
  facts: unknown;
  latest_title: string | null;
  skills: unknown;
}

const skillList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, MAX_SKILLS)
    : [];

/** Retention window: records past `retain_until` never appear in the pool (RA 10173). */
const RETAINED = "(c.retain_until IS NULL OR c.retain_until >= CURRENT_DATE)";

const POOL_SELECT = `SELECT c.id AS candidate_id, c.full_name,
            a.id AS application_id, a.job_description_id, a.status, a.rank_score,
            a.updated_at AS last_screened,
            r.facts, r.extracted #>> '{experience,0,title}' AS latest_title,
            r.extracted -> 'skills' AS skills
       FROM candidates c
       LEFT JOIN LATERAL (
         SELECT id, job_description_id, status, rank_score, updated_at, resume_id
           FROM applications
          WHERE candidate_id = c.id AND rank_score IS NOT NULL
          ORDER BY updated_at DESC LIMIT 1
       ) a ON true
       LEFT JOIN LATERAL (
         SELECT facts, extracted FROM resumes
          WHERE candidate_id = c.id
          ORDER BY (id = a.resume_id) DESC NULLS LAST, created_at DESC LIMIT 1
       ) r ON true`;

const toPoolCandidate = (r: PoolRow): PoolCandidate => ({
  candidateId: r.candidate_id,
  fullName: r.full_name?.trim() ?? "",
  title: r.latest_title?.trim() ?? "",
  totalYears: readFacts(r.facts).totalYears,
  skills: skillList(r.skills),
  status: r.status,
  lastScore: r.rank_score,
  lastScreenedAt: r.last_screened ? new Date(r.last_screened).toISOString() : null,
  applicationId: r.application_id,
  jobId: r.job_description_id,
});

export async function listPoolCandidates(db: Queryable): Promise<PoolCandidate[]> {
  const res = await db.query<PoolRow>(
    `${POOL_SELECT}
      WHERE ${RETAINED}
      ORDER BY a.updated_at DESC NULLS LAST, c.created_at DESC
      LIMIT ${DIRECTORY_LIMIT}`,
  );
  return res.rows.map(toPoolCandidate);
}

/** Cards for these candidates (expired ones are dropped), keyed by candidate id. */
export async function getPoolProfiles(
  db: Queryable,
  candidateIds: ReadonlyArray<string>,
): Promise<Map<string, PoolCandidate>> {
  const profiles = new Map<string, PoolCandidate>();
  if (candidateIds.length === 0) return profiles;
  const res = await db.query<PoolRow>(
    `${POOL_SELECT}
      WHERE c.id = ANY($1::uuid[]) AND ${RETAINED}`,
    [candidateIds],
  );
  res.rows.forEach((row) => profiles.set(row.candidate_id, toPoolCandidate(row)));
  return profiles;
}

export interface PoolCounts {
  candidates: number;
  resumesIndexed: number;
}

export async function getPoolCounts(db: Queryable): Promise<PoolCounts> {
  const res = await db.query<{ candidates: number; indexed: number }>(
    `SELECT (SELECT count(*)::int FROM candidates
              WHERE retain_until IS NULL OR retain_until >= CURRENT_DATE) AS candidates,
            (SELECT count(*)::int FROM resumes WHERE embedding_model IS NOT NULL) AS indexed`,
  );
  return { candidates: res.rows[0]?.candidates ?? 0, resumesIndexed: res.rows[0]?.indexed ?? 0 };
}
