import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn(() => ({ pool: true })) }));
vi.mock("@/lib/screening/runScreening", () => ({ handleScreenJob: vi.fn() }));

import { DRAIN_FILE_CONCURRENCY, drainQueue, shouldStartDrain } from "@/lib/queue/drain";
import { handleScreenJob } from "@/lib/screening/runScreening";
import { fakeDb } from "./helpers/fakeDb";

const state = (over: Partial<{ ready: number; active: number; stale: number }> = {}) => ({
  ready: 0,
  active: 0,
  stale: 0,
  ...over,
});

describe("shouldStartDrain", () => {
  it("starts only when files are waiting and fewer than the concurrency are in progress", async () => {
    const boss = { supervise: vi.fn() };
    expect(await shouldStartDrain(boss, fakeDb(() => [state({ ready: 2 })]).db)).toBe(true);
    expect(await shouldStartDrain(boss, fakeDb(() => [state({ ready: 0 })]).db)).toBe(false);
    expect(
      await shouldStartDrain(boss, fakeDb(() => [state({ ready: 2, active: DRAIN_FILE_CONCURRENCY })]).db),
    ).toBe(false);
    expect(boss.supervise).not.toHaveBeenCalled();
  });

  it("expires files whose function died, then looks again", async () => {
    const boss = { supervise: vi.fn() };
    const rows = [state({ ready: 0, active: 3, stale: 3 }), state({ ready: 3, active: 0, stale: 0 })];
    const { db } = fakeDb((_call, i) => [rows[i]]);

    expect(await shouldStartDrain(boss, db)).toBe(true);
    expect(boss.supervise).toHaveBeenCalledWith("screen-application");
  });

  it("does nothing when the queue tables do not exist yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb(() => {
      throw new Error('relation "pgboss.job" does not exist');
    });
    expect(await shouldStartDrain({ supervise: vi.fn() }, db)).toBe(false);
  });

  it("only looks at the screening queue", async () => {
    const { db, calls } = fakeDb(() => [state()]);
    await shouldStartDrain({ supervise: vi.fn() }, db);
    expect(calls[0].values).toEqual(["screen-application"]);
    expect(calls[0].text).toContain("FROM pgboss.job");
  });
});

describe("drainQueue", () => {
  const job = (n: number, over: Record<string, unknown> = {}) => ({
    id: `job-${n}`,
    data: { runFileId: `file-${n}` },
    retryCount: 0,
    retryLimit: 2,
    ...over,
  });

  const makeBoss = (batches: Array<ReturnType<typeof job>[]>) => {
    const queue = [...batches];
    return {
      updateQueue: vi.fn().mockResolvedValue(undefined),
      fetch: vi.fn(async () => queue.shift() ?? []),
      complete: vi.fn().mockResolvedValue(undefined),
      fail: vi.fn().mockResolvedValue(undefined),
    };
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(handleScreenJob).mockResolvedValue(undefined);
  });

  it("screens each batch, completes the jobs and stops when the queue is empty", async () => {
    const boss = makeBoss([[job(1), job(2), job(3)], [job(4)]]);

    const result = await drainQueue(boss as never);

    expect(result).toEqual({ processed: 4, failed: 0, reason: "empty" });
    expect(boss.fetch).toHaveBeenCalledWith("screen-application", {
      batchSize: DRAIN_FILE_CONCURRENCY,
      includeMetadata: true,
    });
    expect(boss.complete.mock.calls.map((c) => c[1])).toEqual(["job-1", "job-2", "job-3", "job-4"]);
    expect(boss.fail).not.toHaveBeenCalled();
  });

  it("hands the attempt number and retry limit to the screening step", async () => {
    const boss = makeBoss([[job(1, { retryCount: 1, retryLimit: 2 })]]);
    await drainQueue(boss as never);
    expect(handleScreenJob).toHaveBeenCalledWith(
      expect.anything(),
      { runFileId: "file-1" },
      { retryCount: 1, retryLimit: 2 },
    );
  });

  it("fails a job that throws (the queue retries it) and keeps going with the rest", async () => {
    vi.mocked(handleScreenJob).mockImplementation(async (_pool, payload) => {
      if ((payload as { runFileId: string }).runFileId === "file-2") throw new Error("openai 429");
    });
    const boss = makeBoss([[job(1), job(2), job(3)]]);

    const result = await drainQueue(boss as never);

    expect(result).toEqual({ processed: 2, failed: 1, reason: "empty" });
    expect(boss.fail).toHaveBeenCalledWith("screen-application", "job-2", { message: "openai 429" });
    expect(boss.complete.mock.calls.map((c) => c[1])).toEqual(["job-1", "job-3"]);
  });

  it("stops taking new files once the time budget is spent", async () => {
    let clock = 0;
    const boss = makeBoss([[job(1)], [job(2)], [job(3)]]);
    vi.mocked(handleScreenJob).mockImplementation(async () => {
      clock += 60_000;
    });

    const result = await drainQueue(boss as never, { budgetMs: 100_000, now: () => clock });

    // 0s -> batch 1 (60s) -> batch 2 (120s) -> over budget: batch 3 is left for the next drain.
    expect(result).toEqual({ processed: 2, failed: 0, reason: "budget" });
    expect(boss.fetch).toHaveBeenCalledTimes(2);
  });

  it("shortens the queue expiry so a killed attempt is retried soon", async () => {
    const boss = makeBoss([]);
    await drainQueue(boss as never);
    expect(boss.updateQueue).toHaveBeenCalledWith("screen-application", { expireInSeconds: 360 });
  });

  it("still drains when the expiry update fails", async () => {
    const boss = makeBoss([[job(1)]]);
    boss.updateQueue.mockRejectedValue(new Error("nope"));
    expect(await drainQueue(boss as never)).toMatchObject({ processed: 1 });
  });
});
