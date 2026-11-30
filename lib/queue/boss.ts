/**
 * pg-boss on Postgres. It needs a DIRECT or session-mode connection (`DATABASE_URL_UNPOOLED`): a
 * transaction-pooled endpoint (pgbouncer / Supabase port 6543) breaks pg-boss's LISTEN/NOTIFY and
 * advisory locks.
 * The web app only produces jobs (`role: "producer"`, no maintenance loops); `npm run worker`
 * consumes them (`role: "worker"`, also runs pg-boss's own retry/expiry supervision).
 */
import { PgBoss } from "pg-boss";
import { poolConnection } from "@/lib/databaseSsl.mjs";
import { normalizeDatabaseUrl } from "@/lib/databaseUrl";
import { SCREEN_QUEUE, SCREEN_QUEUE_OPTIONS } from "@/lib/queue/jobs";

type Env = Record<string, string | undefined>;

export function getQueueConnectionString(env: Env = process.env): string {
  const unpooled = env.DATABASE_URL_UNPOOLED?.trim();
  const url = unpooled || env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL_UNPOOLED is not configured");
  if (!unpooled) {
    console.warn(
      "[queue] DATABASE_URL_UNPOOLED is not set; falling back to DATABASE_URL. " +
        "A pooled (pgbouncer) endpoint can break the job queue.",
    );
  }
  return normalizeDatabaseUrl(url);
}

export type BossRole = "producer" | "worker";

export async function startBoss(role: BossRole, env: Env = process.env): Promise<PgBoss> {
  const boss = new PgBoss({
    ...poolConnection(getQueueConnectionString(env)),
    max: role === "worker" ? 5 : 2,
    application_name: `resumeiq-${role}`,
    ...(role === "producer" ? { supervise: false, schedule: false } : {}),
  });
  boss.on("error", (err) => console.error("[queue] pg-boss error", err));
  await boss.start();
  await boss.createQueue(SCREEN_QUEUE, SCREEN_QUEUE_OPTIONS);
  return boss;
}

declare global {
  // eslint-disable-next-line no-var
  var __resumeIqBoss: Promise<PgBoss> | undefined;
}

/** The web app's shared producer. A failed start is not cached, so the next request retries. */
export function getBoss(): Promise<PgBoss> {
  if (!globalThis.__resumeIqBoss) {
    globalThis.__resumeIqBoss = startBoss("producer").catch((err) => {
      globalThis.__resumeIqBoss = undefined;
      throw err;
    });
  }
  return globalThis.__resumeIqBoss;
}
