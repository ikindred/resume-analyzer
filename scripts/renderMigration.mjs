/**
 * Fills the `__EMBEDDING_DIM__` token in a migration with the deployment's EMBEDDING_DIM, so the
 * pgvector column size always matches the embedding model. Files without the token pass through.
 */
export const EMBEDDING_DIM_TOKEN = "__EMBEDDING_DIM__";
const DEFAULT_EMBEDDING_DIM = 1536;
/** pgvector's hnsw index supports at most 2000 dimensions for `vector`. */
const MAX_EMBEDDING_DIM = 2000;

export function resolveEmbeddingDim(env) {
  const raw = (env.EMBEDDING_DIM ?? "").trim();
  if (!raw) return DEFAULT_EMBEDDING_DIM;
  const dim = Number(raw);
  if (!Number.isInteger(dim) || dim < 1 || dim > MAX_EMBEDDING_DIM) {
    throw new Error(`EMBEDDING_DIM must be an integer between 1 and ${MAX_EMBEDDING_DIM}, got "${raw}"`);
  }
  return dim;
}

export function renderMigration(sql, env) {
  if (!sql.includes(EMBEDDING_DIM_TOKEN)) return sql;
  return sql.split(EMBEDDING_DIM_TOKEN).join(String(resolveEmbeddingDim(env)));
}
