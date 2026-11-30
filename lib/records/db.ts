import type { Pool, QueryResult, QueryResultRow } from "pg";

/** Anything with `query`: a Pool, a PoolClient or a test fake. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

/** Runs `fn` in one transaction; rolls back and rethrows on any error. */
export async function withTransaction<T>(
  pool: Pool,
  fn: (db: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
