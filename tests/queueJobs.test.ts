import { afterEach, describe, expect, it, vi } from "vitest";
import { getQueueConnectionString } from "@/lib/queue/boss";
import {
  enqueueScreenFiles,
  SCREEN_QUEUE,
  SCREEN_QUEUE_OPTIONS,
  SCREEN_RETRY_LIMIT,
  screenJobSchema,
} from "@/lib/queue/jobs";

/** zod 4 only accepts RFC 4122 uuids (version + variant nibbles), like gen_random_uuid(). */
const ID = "44444444-4444-4444-8444-444444444444";

describe("screen job contract", () => {
  it("accepts only a run file uuid as payload", () => {
    expect(screenJobSchema.parse({ runFileId: ID })).toEqual({ runFileId: ID });
    expect(() => screenJobSchema.parse({ runFileId: "nope" })).toThrow();
    expect(() => screenJobSchema.parse({})).toThrow();
  });

  it("retries a bounded number of times, with backoff", () => {
    expect(SCREEN_QUEUE_OPTIONS.retryLimit).toBe(SCREEN_RETRY_LIMIT);
    expect(SCREEN_QUEUE_OPTIONS.retryBackoff).toBe(true);
  });

  it("enqueueScreenFiles sends one job per run file and counts them", async () => {
    const send = vi.fn().mockResolvedValue("job-id");
    const queued = await enqueueScreenFiles({ send } as never, [ID, "55555555-5555-5555-5555-555555555555"]);
    expect(queued).toBe(2);
    expect(send).toHaveBeenNthCalledWith(1, SCREEN_QUEUE, { runFileId: ID });
  });

  it("enqueueScreenFiles throws when pg-boss refuses a job", async () => {
    const send = vi.fn().mockResolvedValue(null);
    await expect(enqueueScreenFiles({ send } as never, [ID])).rejects.toThrow(ID);
  });
});

describe("getQueueConnectionString", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prefers the unpooled url and normalizes sslmode", () => {
    const url = getQueueConnectionString({
      DATABASE_URL_UNPOOLED: "postgres://u:p@direct.example/db?sslmode=require",
      DATABASE_URL: "postgres://u:p@pooler.example/db",
    });
    expect(url).toBe("postgres://u:p@direct.example/db?sslmode=verify-full");
  });

  it("falls back to DATABASE_URL with a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(getQueueConnectionString({ DATABASE_URL: "postgres://u:p@pooler.example/db" })).toBe(
      "postgres://u:p@pooler.example/db",
    );
    expect(warn).toHaveBeenCalled();
  });

  it("throws when no database url is configured", () => {
    expect(() => getQueueConnectionString({})).toThrow("DATABASE_URL_UNPOOLED");
  });
});
