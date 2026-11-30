import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
vi.mock("@/lib/queue/boss", () => ({ getBoss: vi.fn() }));
vi.mock("@/lib/queue/drain", () => ({ shouldStartDrain: vi.fn(), drainQueue: vi.fn() }));

import { waitUntil } from "@vercel/functions";
import { POST, maxDuration } from "@/app/api/queue/drain/route";
import { getBoss } from "@/lib/queue/boss";
import { drainQueue, shouldStartDrain } from "@/lib/queue/drain";

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(getBoss).mockResolvedValue({ boss: true } as never);
});

describe("POST /api/queue/drain", () => {
  it("answers { started: false } and does no work when nothing needs screening", async () => {
    vi.mocked(shouldStartDrain).mockResolvedValue(false);

    const res = await POST();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ started: false });
    expect(drainQueue).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("starts the drain in the background and answers 202 right away", async () => {
    vi.mocked(shouldStartDrain).mockResolvedValue(true);
    vi.mocked(drainQueue).mockResolvedValue({ processed: 1, failed: 0, reason: "empty" });

    const res = await POST();

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ started: true });
    expect(drainQueue).toHaveBeenCalledTimes(1);
    // The work is handed to waitUntil so the function stays alive after the response.
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(vi.mocked(waitUntil).mock.calls[0][0]).resolves.toBeUndefined();
  });

  it("logs a crashed drain instead of failing the request", async () => {
    vi.mocked(shouldStartDrain).mockResolvedValue(true);
    vi.mocked(drainQueue).mockRejectedValue(new Error("boom"));

    const res = await POST();

    expect(res.status).toBe(202);
    await vi.mocked(waitUntil).mock.calls[0][0];
    expect(console.error).toHaveBeenCalledWith("[drain] crashed", expect.any(Error));
  });

  it("500s without leaking the error when the queue is unreachable", async () => {
    vi.mocked(getBoss).mockRejectedValue(new Error("connection refused"));

    const res = await POST();

    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection refused");
  });

  it("is allowed to run for the longest a Hobby function may", () => {
    expect(maxDuration).toBe(300);
  });
});
