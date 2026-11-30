/**
 * The resume text a criterion score cites. `criterion_scores.evidence_chunk_ids` only stores ids;
 * the candidate page needs the chunk content and a display tag to show them as quotes.
 */
import type { Queryable } from "@/lib/records/db";

export interface EvidenceChunk {
  id: number;
  section: string;
  ordinal: number;
  content: string;
  /** e.g. `#exp-1 · Lead Engineer`. */
  tag: string;
}

/** `#<meta.tag>` (falls back to `<section>-<ordinal>`) plus the job title or company when known. */
export function chunkTag(section: string, ordinal: number, meta: unknown): string {
  const m = (meta ?? {}) as Record<string, unknown>;
  const base = typeof m.tag === "string" && m.tag.trim() ? m.tag.trim() : `${section}-${ordinal}`;
  const label = [m.title, m.company].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return label ? `#${base} · ${label.trim()}` : `#${base}`;
}

/**
 * Chunks of ONE resume by id. Filtering on `resume_id` means a stray id (a model hallucination
 * that slipped through, or another candidate's chunk) can never leak into this candidate's page.
 */
export async function getEvidenceChunks(
  db: Queryable,
  resumeId: string,
  ids: ReadonlyArray<number>,
): Promise<EvidenceChunk[]> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return [];

  const res = await db.query<{
    id: string | number;
    section: string;
    ordinal: number;
    content: string;
    meta: unknown;
  }>(
    `SELECT id, section, ordinal, content, meta
       FROM resume_chunks
      WHERE resume_id = $1 AND id = ANY($2::bigint[])
      ORDER BY ordinal`,
    [resumeId, unique],
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    section: r.section,
    ordinal: r.ordinal,
    content: r.content,
    tag: chunkTag(r.section, r.ordinal, r.meta),
  }));
}
