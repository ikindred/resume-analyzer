import type { Pool } from "pg";
import { getEmbeddingConfig, embedTexts, type EmbedContext } from "@/lib/llm/embeddings";
import { chunkResume } from "@/lib/rag/chunker";
import { toVectorLiteral } from "@/lib/rag/vector";
import { withTransaction } from "@/lib/records/db";

export type EmbedResumeResult =
  | { status: "skipped" }
  | { status: "embedded"; chunks: number; model: string };

export interface EmbedResumeOptions {
  /** Re-chunk and re-embed even when `embedding_model` is already set. */
  force?: boolean;
  ctx?: EmbedContext;
}

const COLUMNS_PER_CHUNK = 6;

/**
 * Chunk → embed → store `resume_chunks` → set `resumes.embedding_model`. A resume that already
 * has `embedding_model` is a no-op (no model call). The embedding request runs OUTSIDE the DB
 * transaction; the write is one transaction that re-checks the flag under a row lock.
 */
export async function embedResume(
  pool: Pool,
  resumeId: string,
  options: EmbedResumeOptions = {},
): Promise<EmbedResumeResult> {
  const found = await pool.query<{
    extracted: unknown;
    raw_text: string;
    embedding_model: string | null;
  }>("SELECT extracted, raw_text, embedding_model FROM resumes WHERE id = $1", [resumeId]);
  const row = found.rows[0];
  if (!row) throw new Error(`Resume ${resumeId} not found`);
  if (row.embedding_model && !options.force) return { status: "skipped" };

  const chunks = chunkResume(row.extracted, row.raw_text);
  const model = getEmbeddingConfig().model;
  if (chunks.length === 0) console.warn(`[rag] resume ${resumeId} produced no chunks`);
  const vectors = chunks.length > 0 ? await embedTexts(chunks.map((c) => c.content), options.ctx) : [];

  return withTransaction(pool, async (db) => {
    const locked = await db.query<{ embedding_model: string | null }>(
      "SELECT embedding_model FROM resumes WHERE id = $1 FOR UPDATE",
      [resumeId],
    );
    if (locked.rows[0]?.embedding_model && !options.force) return { status: "skipped" as const };

    await db.query("DELETE FROM resume_chunks WHERE resume_id = $1", [resumeId]);
    if (chunks.length > 0) {
      const placeholders = chunks.map((_, i) => {
        const b = i * COLUMNS_PER_CHUNK;
        return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}::vector)`;
      });
      const values = chunks.flatMap((c, i) => [
        resumeId,
        c.section,
        c.ordinal,
        c.content,
        c.meta,
        toVectorLiteral(vectors[i]),
      ]);
      await db.query(
        `INSERT INTO resume_chunks (resume_id, section, ordinal, content, meta, embedding)
         VALUES ${placeholders.join(", ")}`,
        values,
      );
    }
    await db.query("UPDATE resumes SET embedding_model = $2 WHERE id = $1", [resumeId, model]);
    return { status: "embedded" as const, chunks: chunks.length, model };
  });
}
