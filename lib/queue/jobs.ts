/**
 * The screening queue contract: one job per uploaded file. The payload carries only the
 * `run_files` id; bytes and settings live in Postgres, so a retry reads fresh state.
 */
import type { PgBoss } from "pg-boss";
import { z } from "zod";

export const SCREEN_QUEUE = "screen-application";

/** Retries after a failed attempt; the worker marks the file failed once these are used up. */
export const SCREEN_RETRY_LIMIT = 2;

export const SCREEN_QUEUE_OPTIONS = {
  retryLimit: SCREEN_RETRY_LIMIT,
  retryDelay: 30,
  retryBackoff: true,
  /** A file with OCR plus ~10 judge calls can legitimately run for minutes. */
  expireInSeconds: 30 * 60,
} as const;

export const screenJobSchema = z.object({ runFileId: z.string().uuid() });
export type ScreenJobData = z.infer<typeof screenJobSchema>;

/** Queues one job per run file. Returns how many were accepted. */
export async function enqueueScreenFiles(
  boss: Pick<PgBoss, "send">,
  runFileIds: ReadonlyArray<string>,
): Promise<number> {
  let queued = 0;
  for (const runFileId of runFileIds) {
    const id = await boss.send(SCREEN_QUEUE, { runFileId } satisfies ScreenJobData);
    if (id === null) throw new Error(`Could not queue run file ${runFileId}`);
    queued += 1;
  }
  return queued;
}
