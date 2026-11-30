/**
 * Screening worker: consumes `screen-application` jobs queued by POST /api/runs.
 *   npm run worker
 * Needs DATABASE_URL_UNPOOLED (a direct Postgres connection; the pooled Neon endpoint is pgbouncer),
 * plus the provider keys used by the run. Stop with Ctrl-C: running files get a grace period to
 * finish; anything unfinished is retried by pg-boss.
 */
import "./load-env.mjs";
import { getPool } from "../lib/db";
import { startBoss } from "../lib/queue/boss";
import { SCREEN_QUEUE } from "../lib/queue/jobs";
import { handleScreenJob } from "../lib/screening/runScreening";

/** Files processed at once; model calls are further capped by SCREENING_CONCURRENCY. */
const FILE_CONCURRENCY = 3;
const SHUTDOWN_TIMEOUT_MS = 60_000;

async function main() {
  const pool = getPool();
  const boss = await startBoss("worker");

  await boss.work(
    SCREEN_QUEUE,
    { localConcurrency: FILE_CONCURRENCY, includeMetadata: true },
    async (jobs) => {
      await Promise.all(
        jobs.map((job) =>
          handleScreenJob(pool, job.data, { retryCount: job.retryCount, retryLimit: job.retryLimit }),
        ),
      );
    },
  );
  console.log(`[worker] listening on "${SCREEN_QUEUE}" (${FILE_CONCURRENCY} files at a time)`);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] ${signal}: finishing running files…`);
    await boss.stop({ graceful: true, timeout: SHUTDOWN_TIMEOUT_MS });
    await pool.end().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
