/**
 * Hybrid evidence retrieval for one (resume, requirement): vector top 20 + keyword top 20, merged
 * with Reciprocal Rank Fusion (k = 60), top 5 returned (PLAN §4). The query vector is the
 * requirement's STORED embedding, so retrieval makes no embedding call.
 */
import type { Queryable } from "@/lib/records/db";

export const RRF_K = 60;
export const RETRIEVE_CANDIDATES = 20;
export const RETRIEVE_TOP_K = 5;

export interface RrfOptions {
  k?: number;
  limit?: number;
}

/**
 * Pure RRF over ranked id lists (best first). score(id) = Σ 1 / (k + rank), rank starting at 1;
 * an id repeated inside one list counts once, at its best rank. Ties break on id ascending, so the
 * same lists always give the same order.
 */
export function rrfScores(
  lists: ReadonlyArray<ReadonlyArray<number>>,
  k: number = RRF_K,
): Map<number, number> {
  const scores = new Map<number, number>();
  lists.forEach((list) => {
    const seen = new Set<number>();
    list.forEach((id) => {
      if (seen.has(id)) return;
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + seen.size));
    });
  });
  return scores;
}

export function rrfMerge(
  lists: ReadonlyArray<ReadonlyArray<number>>,
  options: RrfOptions = {},
): number[] {
  const limit = options.limit ?? RETRIEVE_TOP_K;
  return Array.from(rrfScores(lists, options.k ?? RRF_K).entries())
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, Math.max(0, limit))
    .map(([id]) => id);
}

/**
 * OR-query for `to_tsquery`: `plainto_tsquery` ANDs every word, which almost never matches a whole
 * requirement label inside one chunk. Only [a-z0-9] words survive, so the string is always a valid
 * tsquery. Null when nothing usable is left.
 */
export function keywordQuery(label: string): string | null {
  const words = label.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const unique = Array.from(new Set(words.filter((w) => w.length >= 2)));
  return unique.length > 0 ? unique.join(" | ") : null;
}

export interface RetrievedChunk {
  id: number;
  section: string;
  ordinal: number;
  content: string;
  /** Display tag such as "exp-1"; falls back to "<section>-<ordinal>". */
  tag: string;
}

export interface RetrieveInput {
  resumeId: string;
  requirementId: string;
  label: string;
  limit?: number;
}

interface IdRow {
  id: string | number;
}

interface ChunkRow extends IdRow {
  section: string;
  ordinal: number;
  content: string;
  meta: { tag?: unknown } | null;
}

/** bigserial ids arrive from `pg` as strings. */
const toId = (row: IdRow): number => Number(row.id);

export async function retrieveEvidence(
  db: Queryable,
  input: RetrieveInput,
): Promise<RetrievedChunk[]> {
  const limit = input.limit ?? RETRIEVE_TOP_K;

  // Cross join on the requirement row: an exact distance sort over this resume's few chunks.
  const vec = await db.query<IdRow>(
    `SELECT c.id
       FROM resume_chunks c, job_requirements r
      WHERE c.resume_id = $1 AND r.id = $2 AND r.embedding IS NOT NULL
      ORDER BY c.embedding <=> r.embedding, c.id
      LIMIT ${RETRIEVE_CANDIDATES}`,
    [input.resumeId, input.requirementId],
  );

  const query = keywordQuery(input.label);
  const kw = query
    ? await db.query<IdRow>(
        `SELECT c.id
           FROM resume_chunks c, to_tsquery('english', $2) q
          WHERE c.resume_id = $1 AND c.tsv @@ q
          ORDER BY ts_rank(c.tsv, q) DESC, c.id
          LIMIT ${RETRIEVE_CANDIDATES}`,
        [input.resumeId, query],
      )
    : { rows: [] as IdRow[] };

  const ids = rrfMerge([vec.rows.map(toId), kw.rows.map(toId)], { limit });
  if (ids.length === 0) return [];

  const chunks = await db.query<ChunkRow>(
    `SELECT id, section, ordinal, content, meta
       FROM resume_chunks
      WHERE resume_id = $1 AND id = ANY($2::bigint[])`,
    [input.resumeId, ids],
  );
  const byId = new Map<number, ChunkRow>();
  chunks.rows.forEach((row) => byId.set(toId(row), row));

  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const tag = typeof row.meta?.tag === "string" && row.meta.tag ? row.meta.tag : `${row.section}-${row.ordinal}`;
    return [{ id, section: row.section, ordinal: row.ordinal, content: row.content, tag }];
  });
}
