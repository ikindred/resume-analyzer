export const EMBEDDING_DIM_TOKEN: string;
export function resolveEmbeddingDim(env: Record<string, string | undefined>): number;
export function renderMigration(sql: string, env: Record<string, string | undefined>): string;
