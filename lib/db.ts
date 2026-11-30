import { Pool } from "pg";
import { poolConnection } from "@/lib/databaseSsl.mjs";
import { normalizeDatabaseUrl } from "@/lib/databaseUrl";

declare global {
  // eslint-disable-next-line no-var
  var __resumeIqPool: Pool | undefined;
}

const POOL_MAX = 10;
const POOL_MIN = 2;
const IDLE_TIMEOUT_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 20_000;

function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url?.trim()) {
    throw new Error("DATABASE_URL is not configured");
  }
  return normalizeDatabaseUrl(url);
}

export function getPool(): Pool {
  if (globalThis.__resumeIqPool) return globalThis.__resumeIqPool;

  const pool = new Pool({
    // Supabase hosts get verified TLS (their CA is not in Node's trust store); see lib/databaseSsl.mjs.
    ...poolConnection(getDatabaseUrl()),
    max: POOL_MAX,
    // A remote database (measured on Neon us-east-1: ~2.8 s to open a connection, ~225 ms per query)
    // makes reconnecting the dominant cost, so keep connections around instead of the 10 s default.
    min: POOL_MIN,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    keepAlive: true,
  });

  // The server may drop an idle connection; without a listener that event would crash the process.
  // The pool discards the dead client and opens a new one on demand.
  pool.on("error", (err) => console.error("[db] idle client error", err));

  // Cached in every mode: otherwise each getPool() call (every request) opens a new connection.
  globalThis.__resumeIqPool = pool;

  return pool;
}

