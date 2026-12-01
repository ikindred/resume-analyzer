/**
 * Talent pool search (PLAN Phase 6). Two modes over every indexed resume that is still inside its
 * retention window:
 *  - free text: ONE query embedding (ledger row `embed`), vector top 50 + keyword top 50 chunks merged
 *    with RRF, grouped by candidate, best chunk returned as the cited snippet;
 *  - match against a job: the job's STORED must-have embeddings are the queries (no embedding call);
 *    a resume ranks high only when every must-have has a chunk above `POOL_MATCH_MIN_SIM`.
 * Filters run in SQL before ranking so the top-N is never starved by rows that would be dropped.
 */
import { embedTexts } from "@/lib/llm/embeddings";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { keywordQuery, rrfScores } from "@/lib/rag/retrieve";
import { toVectorLiteral } from "@/lib/rag/vector";
import type { Queryable } from "@/lib/records/db";
import { chunkTag } from "@/lib/records/evidence";
import { getShortlist } from "@/lib/records/shortlist";
import { getPoolProfiles } from "@/lib/records/talentPool";
import type { Recommendation } from "@/lib/scoring/recommendation";
import type { PoolFilters, SearchRequest } from "@/lib/schemas/talent";
import type { TalentSearchHit } from "@/lib/talent/client";
import type { PoolCandidate } from "@/lib/talent/poolFilters";
import {
  groupByCandidate,
  normalizeRrf,
  readMatchMinSim,
  scoreJobMatch,
  similarityToScore,
  type CandidateGroup,
  type ChunkHit,
  type JobMatch,
  type RequirementSimilarity,
} from "@/lib/talent/rank";

export const POOL_RESULT_LIMIT = 20;
/** Chunks fetched per retrieval side (vector, keyword) before fusion. */
export const POOL_CHUNK_CANDIDATES = 50;
/** With a job AND a query: candidates the query must also surface. */
export const POOL_INTERSECT_LIMIT = 100;
const SNIPPET_CHARS = 280;

export class JobNotFoundError extends Error {
  constructor() {
    super("Job not found.");
    this.name = "JobNotFoundError";
  }
}

export class JobNotIndexedError extends Error {
  constructor() {
    super("This job's requirements are not indexed yet. Run `npm run reindex -- --missing` and try again.");
    this.name = "JobNotIndexedError";
  }
}

export interface SearchDeps {
  embed?: (texts: string[]) => Promise<number[][]>;
  minSim?: number;
}

/** Collapses whitespace and cuts at a word boundary. */
export function toSnippet(content: string, max: number = SNIPPET_CHARS): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Appends the filter values to `params` and returns the `AND ...` SQL they need. The SQL refers to
 * the aliases `r` (resumes) and `cand` (candidates) only.
 */
export function filterSql(filters: PoolFilters, params: unknown[]): string {
  const clauses: string[] = [];
  const add = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  if (filters.minYears !== undefined) {
    clauses.push(`COALESCE((r.facts->>'totalYears')::numeric, -1) >= ${add(filters.minYears)}`);
  }
  (filters.skills ?? []).forEach((skill) => {
    clauses.push(
      `EXISTS (SELECT 1 FROM resume_chunks s WHERE s.resume_id = r.id
                 AND s.tsv @@ plainto_tsquery('english', ${add(skill)}))`,
    );
  });
  if (filters.excludeRejected) {
    clauses.push(
      `COALESCE((SELECT a.status FROM applications a
                  WHERE a.candidate_id = cand.id AND a.rank_score IS NOT NULL
                  ORDER BY a.updated_at DESC LIMIT 1), '') <> 'rejected'`,
    );
  }
  if (filters.screenedWithinMonths !== undefined) {
    clauses.push(
      `EXISTS (SELECT 1 FROM applications a
                WHERE a.candidate_id = cand.id AND a.rank_score IS NOT NULL
                  AND a.updated_at >= now() - make_interval(months => ${add(filters.screenedWithinMonths)}::int))`,
    );
  }
  return clauses.map((c) => ` AND ${c}`).join("");
}

/** Embedded resume of a candidate who is still inside the retention window. */
const ELIGIBLE = `r.embedding_model IS NOT NULL
     AND (cand.retain_until IS NULL OR cand.retain_until >= CURRENT_DATE)`;

interface ChunkRow {
  id: string | number;
  candidate_id: string;
  section: string;
  ordinal: number;
  content: string;
  meta: unknown;
}

/** Free-text ranking: vector + keyword chunk lists, RRF, grouped by candidate. */
async function rankByQuery(
  db: Queryable,
  query: string,
  filters: PoolFilters,
  embed: (texts: string[]) => Promise<number[][]>,
  limit: number,
): Promise<CandidateGroup[]> {
  const [vector] = await embed([query]);
  const vecParams: unknown[] = [toVectorLiteral(vector)];
  const vec = await db.query<ChunkRow>(
    `SELECT c.id, r.candidate_id, c.section, c.ordinal, c.content, c.meta
       FROM resume_chunks c
       JOIN resumes r ON r.id = c.resume_id
       JOIN candidates cand ON cand.id = r.candidate_id
      WHERE ${ELIGIBLE}${filterSql(filters, vecParams)}
      ORDER BY c.embedding <=> $1::vector, c.id
      LIMIT ${POOL_CHUNK_CANDIDATES}`,
    vecParams,
  );

  const tsQuery = keywordQuery(query);
  const kwParams: unknown[] = [tsQuery];
  const kw = tsQuery
    ? await db.query<ChunkRow>(
        `SELECT c.id, r.candidate_id, c.section, c.ordinal, c.content, c.meta
           FROM resume_chunks c
           JOIN resumes r ON r.id = c.resume_id
           JOIN candidates cand ON cand.id = r.candidate_id,
                to_tsquery('english', $1) q
          WHERE ${ELIGIBLE} AND c.tsv @@ q${filterSql(filters, kwParams)}
          ORDER BY ts_rank(c.tsv, q) DESC, c.id
          LIMIT ${POOL_CHUNK_CANDIDATES}`,
        kwParams,
      )
    : { rows: [] as ChunkRow[] };

  const byId = new Map<number, ChunkRow>();
  [vec.rows, kw.rows].forEach((rows) => rows.forEach((row) => byId.set(Number(row.id), row)));
  const scores = rrfScores([vec.rows.map((r) => Number(r.id)), kw.rows.map((r) => Number(r.id))]);

  const hits: ChunkHit[] = [];
  scores.forEach((rrf, chunkId) => {
    const row = byId.get(chunkId);
    if (!row) return;
    hits.push({
      candidateId: row.candidate_id,
      chunkId,
      rrf,
      section: row.section,
      ordinal: row.ordinal,
      content: row.content,
      meta: row.meta,
    });
  });
  return groupByCandidate(hits, limit);
}

interface RequirementRow {
  id: string;
  kind: string;
  indexed: boolean;
}

async function loadScopedRequirements(db: Queryable, jobId: string): Promise<RequirementRow[]> {
  const res = await db.query<RequirementRow>(
    `SELECT id, kind, embedding IS NOT NULL AS indexed
       FROM job_requirements
      WHERE job_description_id = $1 AND kind <> 'yoe'
        AND version = (SELECT requirements_version FROM job_descriptions WHERE id = $1)
      ORDER BY ordinal`,
    [jobId],
  );
  const musts = res.rows.filter((r) => r.kind === "must");
  return musts.length > 0 ? musts : res.rows;
}

export interface JobMatchOptions {
  filters?: PoolFilters;
  limit?: number;
  minSim?: number;
  /** Only these candidates (the free-text query's hits when a query accompanies the job). */
  restrictTo?: ReadonlySet<string>;
}

/**
 * Pool candidates ranked against a job's must-haves (all non-yoe requirements when it has none).
 * Candidates who already applied to the job are left out. Uses stored requirement embeddings; only
 * a job whose requirements were never embedded triggers an embedding call (once, for the job).
 */
export async function findJobMatches(
  db: Queryable,
  jobId: string,
  options: JobMatchOptions = {},
): Promise<JobMatch[]> {
  const exists = await db.query("SELECT 1 FROM job_descriptions WHERE id = $1", [jobId]);
  if (exists.rows.length === 0) throw new JobNotFoundError();

  let scoped = await loadScopedRequirements(db, jobId);
  if (scoped.some((r) => !r.indexed)) {
    await embedJobRequirements(db, jobId);
    scoped = await loadScopedRequirements(db, jobId);
    if (scoped.some((r) => !r.indexed)) throw new JobNotIndexedError();
  }
  if (scoped.length === 0) return [];

  const params: unknown[] = [jobId, scoped.map((r) => r.id)];
  const rows = await db.query<{
    candidate_id: string;
    requirement_id: string;
    chunk_id: string | number;
    sim: string | number;
  }>(
    `WITH reqs AS (
       SELECT id, embedding FROM job_requirements
        WHERE id = ANY($2::uuid[]) AND embedding IS NOT NULL),
     eligible AS (
       SELECT r.id AS resume_id, r.candidate_id
         FROM resumes r JOIN candidates cand ON cand.id = r.candidate_id
        WHERE ${ELIGIBLE}
          AND NOT EXISTS (SELECT 1 FROM applications a
                           WHERE a.candidate_id = cand.id AND a.job_description_id = $1)
          ${filterSql(options.filters ?? {}, params)})
     SELECT e.candidate_id, q.id AS requirement_id, b.chunk_id, b.sim
       FROM eligible e
       CROSS JOIN reqs q
       CROSS JOIN LATERAL (
         SELECT c.id AS chunk_id, 1 - (c.embedding <=> q.embedding) AS sim
           FROM resume_chunks c
          WHERE c.resume_id = e.resume_id
          ORDER BY c.embedding <=> q.embedding, c.id
          LIMIT 1) b`,
    params,
  );

  const sims: RequirementSimilarity[] = rows.rows.map((r) => ({
    candidateId: r.candidate_id,
    requirementId: r.requirement_id,
    chunkId: Number(r.chunk_id),
    sim: Number(r.sim),
  }));
  const restrict = options.restrictTo;
  return scoreJobMatch(
    sims,
    scoped.map((r) => r.id),
    options.minSim ?? readMatchMinSim(),
  )
    .filter((m) => !restrict || restrict.has(m.candidateId))
    .slice(0, options.limit ?? POOL_RESULT_LIMIT);
}

/** A candidate already screened for the job being matched: ranked by the real screening score. */
export interface ScreenedForJob {
  candidateId: string;
  applicationId: string;
  jobId: string;
  /** The application's rank score, 0-100. */
  score: number;
  mustMet: { met: number; total: number };
  recommendation: Recommendation;
}

/**
 * Everyone screened for the job, best first (the report order), after the pool filters. The filters
 * run in SQL on the application's own resume; `restrictTo` narrows to a free-text query's hits.
 */
export async function findScreenedForJob(
  db: Queryable,
  jobId: string,
  options: { filters?: PoolFilters; restrictTo?: ReadonlySet<string> } = {},
): Promise<ScreenedForJob[]> {
  const params: unknown[] = [jobId];
  const passing = await db.query<{ application_id: string }>(
    `SELECT a.id AS application_id
       FROM applications a
       JOIN resumes r ON r.id = a.resume_id
       JOIN candidates cand ON cand.id = a.candidate_id
      WHERE a.job_description_id = $1 AND a.rank_score IS NOT NULL
        AND (cand.retain_until IS NULL OR cand.retain_until >= CURRENT_DATE)
        ${filterSql(options.filters ?? {}, params)}`,
    params,
  );
  const allowed = new Set(passing.rows.map((r) => r.application_id));
  if (allowed.size === 0) return [];

  const shortlist = await getShortlist(db, jobId);
  const restrict = options.restrictTo;
  return shortlist.items
    .filter((item) => allowed.has(item.applicationId) && (!restrict || restrict.has(item.candidateId)))
    .sort((a, b) => a.reportRank - b.reportRank)
    .map((item) => ({
      candidateId: item.candidateId,
      applicationId: item.applicationId,
      jobId,
      score: item.rankScore,
      mustMet: { met: item.mustMet, total: item.mustTotal },
      recommendation: item.recommendation,
    }));
}

interface HitSeed {
  candidateId: string;
  matchScore: number;
  mustMet?: { met: number; total: number };
  chunk: { section: string; ordinal: number; content: string; meta: unknown } | null;
  /** Set for a candidate already screened for the job: links to that application. */
  screened?: { applicationId: string; jobId: string; recommendation: Recommendation };
}

function toHit(profile: PoolCandidate, seed: HitSeed): TalentSearchHit {
  return {
    candidateId: profile.candidateId,
    fullName: profile.fullName,
    title: profile.title,
    totalYears: profile.totalYears,
    matchScore: seed.matchScore,
    skills: profile.skills,
    lastScreenedAt: profile.lastScreenedAt,
    snippet: seed.chunk
      ? {
          tag: chunkTag(seed.chunk.section, seed.chunk.ordinal, seed.chunk.meta),
          text: toSnippet(seed.chunk.content),
        }
      : null,
    // The profile's own application is its latest across all jobs; a screened hit links to this job's.
    applicationId: seed.screened?.applicationId ?? profile.applicationId,
    jobId: seed.screened?.jobId ?? profile.jobId,
    ...(seed.mustMet ? { mustMet: seed.mustMet } : {}),
    ...(seed.screened ? { screened: { recommendation: seed.screened.recommendation } } : {}),
  };
}

async function hydrate(db: Queryable, seeds: ReadonlyArray<HitSeed>): Promise<TalentSearchHit[]> {
  const profiles = await getPoolProfiles(
    db,
    seeds.map((s) => s.candidateId),
  );
  return seeds.flatMap((seed) => {
    const profile = profiles.get(seed.candidateId);
    return profile ? [toHit(profile, seed)] : [];
  });
}

async function loadChunks(db: Queryable, ids: ReadonlyArray<number>) {
  const byId = new Map<number, { section: string; ordinal: number; content: string; meta: unknown }>();
  if (ids.length === 0) return byId;
  const res = await db.query<{
    id: string | number;
    section: string;
    ordinal: number;
    content: string;
    meta: unknown;
  }>("SELECT id, section, ordinal, content, meta FROM resume_chunks WHERE id = ANY($1::bigint[])", [ids]);
  res.rows.forEach((row) => byId.set(Number(row.id), row));
  return byId;
}

export async function searchPool(
  db: Queryable,
  request: SearchRequest,
  deps: SearchDeps = {},
): Promise<TalentSearchHit[]> {
  const filters = request.filters ?? {};
  const query = request.query ?? "";
  const embed = deps.embed ?? ((texts: string[]) => embedTexts(texts));

  if (request.jobId) {
    const restrictTo = query
      ? new Set((await rankByQuery(db, query, filters, embed, POOL_INTERSECT_LIMIT)).map((g) => g.candidateId))
      : undefined;
    const matches = await findJobMatches(db, request.jobId, { filters, minSim: deps.minSim, restrictTo });
    const screened = await findScreenedForJob(db, request.jobId, { filters, restrictTo });
    const chunks = await loadChunks(
      db,
      matches.flatMap((m) => (m.bestChunkId === null ? [] : [m.bestChunkId])),
    );
    // Everyone already screened for the job comes first, ranked by their real score; pool candidates
    // who could still be added (they match the must-haves but were never screened) follow.
    return hydrate(db, [
      ...screened.map((s) => ({
        candidateId: s.candidateId,
        matchScore: s.score,
        mustMet: s.mustMet,
        chunk: null,
        screened: { applicationId: s.applicationId, jobId: s.jobId, recommendation: s.recommendation },
      })),
      ...matches.map((m) => ({
        candidateId: m.candidateId,
        matchScore: similarityToScore(m.meanSim),
        mustMet: { met: m.met, total: m.total },
        chunk: m.bestChunkId === null ? null : chunks.get(m.bestChunkId) ?? null,
      })),
    ]);
  }

  const groups = await rankByQuery(db, query, filters, embed, POOL_RESULT_LIMIT);
  return hydrate(
    db,
    groups.map((g) => ({ candidateId: g.candidateId, matchScore: normalizeRrf(g.score), chunk: g.best })),
  );
}
