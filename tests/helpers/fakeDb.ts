import { vi } from "vitest";
import type { Pool } from "pg";
import type { Queryable } from "@/lib/records/db";

export interface RecordedCall {
  text: string;
  values: unknown[];
}

export type RowHandler = (call: RecordedCall, index: number) => unknown[];

/** A `Queryable` that records every query and answers with `handler`'s rows (default none). */
export function fakeDb(handler: RowHandler = () => []) {
  const calls: RecordedCall[] = [];
  const db = {
    async query(text: string, values: unknown[] = []) {
      const call = { text, values };
      calls.push(call);
      const rows = handler(call, calls.length - 1);
      return { rows, rowCount: rows.length };
    },
  } as unknown as Queryable;
  return { db, calls };
}

/**
 * A `Pool` whose `query` and transaction client share one recorder and handler.
 * `statements` lists every SQL text in order, including BEGIN / COMMIT / ROLLBACK.
 */
export function fakePool(handler: RowHandler = () => []) {
  const { db, calls } = fakeDb(handler);
  const release = vi.fn();
  const pool = {
    query: db.query.bind(db),
    connect: async () => ({ query: db.query.bind(db), release }),
  } as unknown as Pool;
  return {
    pool,
    calls,
    release,
    statements: () => calls.map((c) => c.text.trim().split(/\s+/).slice(0, 3).join(" ")),
  };
}
