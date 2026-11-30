/**
 * Pure ranking helpers for the talent pool (PLAN Phase 6). No I/O: the SQL lives in `search.ts`.
 * Scores here are RETRIEVAL scores (how well a resume matches a query or the job's must-haves), never
 * the screening score: only the judge + `computeRankScore` produce that.
 */
import { RRF_K } from "@/lib/rag/retrieve";

/** Highest fused score a chunk can get: rank 1 in both lists. */
export const MAX_RRF = 2 / (RRF_K + 1);

/** Default cosine similarity a chunk needs to count as covering a must-have (a starting guess). */
export const DEFAULT_MATCH_MIN_SIM = 0.35;

const clampScore = (value: number): number => Math.min(100, Math.max(0, Math.round(value)));

/** RRF score -> 0-100 as a share of the best attainable fused score. */
export function normalizeRrf(rrf: number): number {
  return clampScore((rrf / MAX_RRF) * 100);
}

/** `POOL_MATCH_MIN_SIM` when it is a number in (0, 1], else the default. */
export function readMatchMinSim(env: Record<string, string | undefined> = process.env): number {
  const raw = Number((env.POOL_MATCH_MIN_SIM ?? "").trim());
  return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : DEFAULT_MATCH_MIN_SIM;
}

export interface ChunkHit {
  candidateId: string;
  chunkId: number;
  rrf: number;
  section: string;
  ordinal: number;
  content: string;
  meta: unknown;
}

export interface CandidateGroup {
  candidateId: string;
  /** Best fused score among the candidate's chunks. */
  score: number;
  /** How many of the candidate's chunks were retrieved. */
  matched: number;
  /** The best-scoring chunk (the cited snippet). */
  best: ChunkHit;
}

/**
 * One group per candidate: max RRF, count of matched chunks, best chunk. Order: score desc, then
 * more matched chunks, then candidate id, so the same hits always give the same list.
 */
export function groupByCandidate(hits: ReadonlyArray<ChunkHit>, limit: number): CandidateGroup[] {
  const groups = new Map<string, CandidateGroup>();
  hits.forEach((hit) => {
    const current = groups.get(hit.candidateId);
    if (!current) {
      groups.set(hit.candidateId, { candidateId: hit.candidateId, score: hit.rrf, matched: 1, best: hit });
      return;
    }
    const better = hit.rrf > current.best.rrf || (hit.rrf === current.best.rrf && hit.chunkId < current.best.chunkId);
    groups.set(hit.candidateId, {
      candidateId: hit.candidateId,
      score: Math.max(current.score, hit.rrf),
      matched: current.matched + 1,
      best: better ? hit : current.best,
    });
  });
  return Array.from(groups.values())
    .sort((a, b) => b.score - a.score || b.matched - a.matched || a.candidateId.localeCompare(b.candidateId))
    .slice(0, Math.max(0, limit));
}

/** Best chunk of one resume for one requirement (cosine similarity, 1 = identical direction). */
export interface RequirementSimilarity {
  candidateId: string;
  requirementId: string;
  sim: number;
  chunkId: number;
}

export interface JobMatch {
  candidateId: string;
  /** Requirements with a chunk at or above the threshold. */
  met: number;
  total: number;
  /** Every requirement is covered: only these rank above the rest. */
  allMet: boolean;
  /** Mean best-chunk similarity over all requirements (a missing one counts 0). */
  meanSim: number;
  /** The chunk with the highest similarity overall (the cited snippet). */
  bestChunkId: number | null;
}

/**
 * "Match against job": a candidate ranks high only when EVERY requirement has at least one chunk at or
 * above `threshold`. Order: all-met first, then mean similarity, then candidate id (deterministic).
 */
export function scoreJobMatch(
  rows: ReadonlyArray<RequirementSimilarity>,
  requirementIds: ReadonlyArray<string>,
  threshold: number,
): JobMatch[] {
  if (requirementIds.length === 0) return [];
  const wanted = new Set(requirementIds);
  const byCandidate = new Map<string, Map<string, RequirementSimilarity>>();

  rows.forEach((row) => {
    if (!wanted.has(row.requirementId)) return;
    const perReq = byCandidate.get(row.candidateId) ?? new Map<string, RequirementSimilarity>();
    const known = perReq.get(row.requirementId);
    if (!known || row.sim > known.sim) perReq.set(row.requirementId, row);
    byCandidate.set(row.candidateId, perReq);
  });

  const matches: JobMatch[] = [];
  byCandidate.forEach((perReq, candidateId) => {
    const best = Array.from(perReq.values());
    const met = best.filter((r) => r.sim >= threshold).length;
    const sum = best.reduce((acc, r) => acc + Math.max(0, r.sim), 0);
    const top = best.reduce<RequirementSimilarity | null>((acc, r) => (!acc || r.sim > acc.sim ? r : acc), null);
    matches.push({
      candidateId,
      met,
      total: requirementIds.length,
      allMet: met === requirementIds.length,
      meanSim: sum / requirementIds.length,
      bestChunkId: top ? top.chunkId : null,
    });
  });

  return matches.sort(
    (a, b) =>
      Number(b.allMet) - Number(a.allMet) ||
      b.meanSim - a.meanSim ||
      a.candidateId.localeCompare(b.candidateId),
  );
}

/** Mean similarity -> 0-100 for display. */
export const similarityToScore = (sim: number): number => clampScore(sim * 100);
