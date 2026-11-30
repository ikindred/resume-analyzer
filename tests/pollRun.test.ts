import { describe, expect, it, vi } from "vitest";
import { isRunFinished, pollRun } from "@/lib/screening/pollRun";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const run = (status: string, completed: number, extra: Record<string, unknown> = {}) => ({
  status,
  total: 3,
  completed,
  failed: 0,
  error: null,
  ...extra,
});

describe("pollRun", () => {
  it("polls until the run is done and reports each step", async () => {
    const responses = [run("queued", 0), run("running", 1), run("done", 3)];
    const fetchImpl = vi.fn(async () => json(responses.shift()));
    const sleep = vi.fn(async () => {});
    const seen: string[] = [];

    const last = await pollRun("run-1", (p) => seen.push(`${p.status}:${p.completed}`), {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });

    expect(seen).toEqual(["queued:0", "running:1", "done:3"]);
    expect(last.status).toBe("done");
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledWith("/api/runs/run-1", expect.objectContaining({ cache: "no-store" }));
  });

  it("keeps the per-file status and drops malformed file rows", async () => {
    const files = [
      { fileName: "a.pdf", status: "done" },
      { fileName: "b.pdf", status: "queued" },
      { fileName: "c.pdf", status: "weird" },
      { status: "done" },
      null,
    ];
    const fetchImpl = vi.fn(async () => json(run("done", 3, { files })));
    const last = await pollRun("run-1", () => {}, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(last.files).toEqual([
      { fileName: "a.pdf", status: "done" },
      { fileName: "b.pdf", status: "queued" },
    ]);
  });

  it("answers an empty file list when the server sends none", async () => {
    const fetchImpl = vi.fn(async () => json(run("done", 3)));
    const last = await pollRun("run-1", () => {}, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(last.files).toEqual([]);
  });

  it("stops on a failed run and keeps its error", async () => {
    const fetchImpl = vi.fn(async () => json(run("failed", 0, { failed: 3, error: "Every file failed." })));
    const last = await pollRun("run-1", () => {}, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(last).toMatchObject({ status: "failed", failed: 3, error: "Every file failed." });
  });

  it("throws the server message when a read fails", async () => {
    const fetchImpl = vi.fn(async () => json({ error: "Run not found." }, 404));
    await expect(
      pollRun("run-1", () => {}, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow("Run not found.");
  });

  it("gives up after the timeout but says the run keeps going", async () => {
    const fetchImpl = vi.fn(async () => json(run("running", 1)));
    await expect(
      pollRun("run-1", () => {}, {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        sleep: async () => {},
        timeoutMs: -1,
      }),
    ).rejects.toThrow(/keeps running in the background/);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();
    await expect(
      pollRun("run-1", () => {}, { fetchImpl: fetchImpl as unknown as typeof fetch, signal: controller.signal }),
    ).rejects.toThrow(/Stopped watching/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("knows which statuses are final", () => {
    expect(isRunFinished("done")).toBe(true);
    expect(isRunFinished("failed")).toBe(true);
    expect(isRunFinished("running")).toBe(false);
  });
});
