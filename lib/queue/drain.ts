/**
 * Serverless screening: processes the pg-boss queue from inside a Vercel function instead of a
 * long-running `npm run worker`. `POST /api/queue/drain` starts a drain; the run's progress banner
 * calls it every few seconds while someone is watching, so the queue keeps moving without anything
 * to start by hand. `npm run worker` still works the same way (pg-boss hands each job to one
 * consumer), and local development may use either.
 *
 * A function lives at most `maxDuration` seconds, so a drain stops taking new files after a budget
 * and finishes the ones it has. A file whose function was killed stays "active" until the queue's
 * expiry (a bit over the function limit) and is then retried like any failed attempt.
 */
import type { PgBoss } from "pg-boss";
import { getPool } from "@/lib/db";
import { SCREEN_QUEUE } from "@/lib/queue/jobs";
import type { Queryable } from "@/lib/records/db";
import { handleScreenJob } from "@/lib/screening/runScreening";

/** Files processed at once (model calls are further capped by SCREENING_CONCURRENCY). */
export const DRAIN_FILE_CONCURRENCY = 3;
/** Stop taking new files after this long; a started batch still has the rest of the function limit. */
export const DRAIN_BUDGET_MS = 150_000;
/** Longer than the function limit, so a killed attempt is retried soon rather than after 30 minutes. */
export const DRAIN_EXPIRE_SECONDS = 6 * 60;

const log = (message: string, detail?: unknown) =>
  detail === undefined ? console.log(`[drain] ${message}`) : console.error(`[drain] ${message}`, detail);

interface QueueState {
  ready: number;
  active: number;
  stale: number;
}

async function readQueueState(db: Queryable): Promise<QueueState> {
  const res = await db.query<QueueState>(
    `SELECT count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after <= now())::int AS ready,
            count(*) FILTER (WHERE state = 'active')::int AS active,
            count(*) FILTER (WHERE state = 'active'
                              AND started_on < now() - make_interval(secs => ${DRAIN_EXPIRE_SECONDS}))::int AS stale
       FROM pgboss.job WHERE name = $1`,
    [SCREEN_QUEUE],
  );
  return res.rows[0] ?? { ready: 0, active: 0, stale: 0 };
}

/**
 * True when files are waiting and fewer than `DRAIN_FILE_CONCURRENCY` are being screened, so
 * repeated calls (one per poll tick) never pile up drains. Also expires files whose function died.
 * A missing pg-boss schema (nothing was ever queued) means there is nothing to do.
 */
export async function shouldStartDrain(
  boss: Pick<PgBoss, "supervise">,
  db: Queryable = getPool(),
): Promise<boolean> {
  try {
    let state = await readQueueState(db);
    if (state.stale > 0) {
      await boss.supervise(SCREEN_QUEUE);
      state = await readQueueState(db);
    }
    return state.ready > 0 && state.active < DRAIN_FILE_CONCURRENCY;
  } catch (err) {
    log("could not read the queue state", err);
    return false;
  }
}

export interface DrainResult {
  processed: number;
  failed: number;
  /** `empty`: nothing left to take. `budget`: time is up; the next call continues. */
  reason: "empty" | "budget";
}

export interface DrainOptions {
  budgetMs?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

type DrainBoss = Pick<PgBoss, "fetch" | "complete" | "fail" | "updateQueue">;

export async function drainQueue(boss: DrainBoss, options: DrainOptions = {}): Promise<DrainResult> {
  const pool = getPool();
  const now = options.now ?? Date.now;
  const budgetMs = options.budgetMs ?? DRAIN_BUDGET_MS;
  const started = now();
  let processed = 0;
  let failed = 0;

  await boss.updateQueue(SCREEN_QUEUE, { expireInSeconds: DRAIN_EXPIRE_SECONDS }).catch((err) => {
    log("could not shorten the queue expiry", err);
  });

  while (now() - started < budgetMs) {
    const jobs = await boss.fetch<unknown>(SCREEN_QUEUE, {
      batchSize: DRAIN_FILE_CONCURRENCY,
      includeMetadata: true,
    });
    if (jobs.length === 0) return { processed, failed, reason: "empty" };

    await Promise.all(
      jobs.map(async (job) => {
        try {
          // Throws on a transient failure until the retries are used up, then marks the file failed.
          await handleScreenJob(pool, job.data, { retryCount: job.retryCount, retryLimit: job.retryLimit });
          await boss.complete(SCREEN_QUEUE, job.id);
          processed += 1;
        } catch (err) {
          failed += 1;
          log(`file failed (attempt ${job.retryCount + 1})`, err);
          const message = err instanceof Error ? err.message : "Screening failed for this file.";
          await boss.fail(SCREEN_QUEUE, job.id, { message }).catch((e) => log("could not fail the job", e));
        }
      }),
    );
  }
  return { processed, failed, reason: "budget" };
}
