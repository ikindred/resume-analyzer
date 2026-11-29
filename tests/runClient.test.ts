import { describe, expect, it, vi } from "vitest";
import { startAndAwaitRun } from "@/lib/screening/runClient";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const run = (over: Record<string, unknown>) => ({
  status: "running",
  total: 2,
  completed: 0,
  failed: 0,
  error: null,
  files: [],
  ...over,
});

const shortlist = {
  requirements: [{ id: "r1", label: "React" }],
  items: [
    {
      rank: 1,
      fileName: "a.pdf",
      fullName: "Jane",
      rankScore: 80,
      gated: false,
      candidateId: "c1",
      resumeId: "res1",
      summary: null,
      criteria: [{ requirementId: "r1", rating: 4, rationale: "ok" }],
      body: {},
    },
  ],
};

/** Responds to each URL in order: [POST start, run polls..., shortlist]. */
function sequence(...responses: Response[]) {
  const queue = responses.slice();
  const fetchImpl = vi.fn(async () => {
    const next = queue.shift();
    if (!next) throw new Error("unexpected extra request");
    return next;
  });
  return fetchImpl as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const noSleep = async () => {};

describe("startAndAwaitRun", () => {
  it("posts, polls until the run is done, then maps the shortlist", async () => {
    const fetchImpl = sequence(
      json({ runId: "run-1", jobId: "job-1", rejected: [{ fileName: "x.txt", error: "bad type" }] }, 202),
      json(run({ completed: 1 })),
      json(run({ status: "done", completed: 2, files: [{ fileName: "b.pdf", status: "failed", error: "unreadable" }] })),
      json(shortlist),
    );
    const progress: number[] = [];

    const result = await startAndAwaitRun("/api/rank", new FormData(), (p) => progress.push(p.completed), {
      fetchImpl,
      sleep: noSleep,
    });

    expect(progress).toEqual([1, 2]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].analysis.criteriaRatings[0]).toMatchObject({ criterion: "React", rating: 4 });
    expect(result.failed).toEqual([
      { fileName: "x.txt", error: "bad type" },
      { fileName: "b.pdf", error: "unreadable" },
    ]);
    const urls = fetchImpl.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(urls).toEqual([
      "/api/rank",
      "/api/runs/run-1",
      "/api/runs/run-1",
      "/api/jobs/job-1/shortlist?runId=run-1&detail=1",
    ]);
  });

  it("throws the server's message when the run cannot start", async () => {
    const fetchImpl = sequence(json({ error: "Confirm that applicants agreed" }, 400));
    await expect(startAndAwaitRun("/api/rank", new FormData(), () => {}, { fetchImpl })).rejects.toThrow(
      "Confirm that applicants agreed",
    );
  });

  it("throws the first file error when every file failed", async () => {
    const fetchImpl = sequence(
      json({ runId: "run-1", jobId: "job-1" }, 202),
      json(run({ status: "failed", failed: 1, files: [{ fileName: "a.pdf", status: "failed", error: "password protected" }] })),
    );
    await expect(
      startAndAwaitRun("/api/analyze", new FormData(), () => {}, { fetchImpl, sleep: noSleep }),
    ).rejects.toThrow("password protected");
  });

  it("stops polling after the timeout and says the run keeps going", async () => {
    const fetchImpl = sequence(json({ runId: "run-1", jobId: "job-1" }, 202), json(run({})), json(run({})));
    await expect(
      startAndAwaitRun("/api/rank", new FormData(), () => {}, { fetchImpl, sleep: noSleep, timeoutMs: -1 }),
    ).rejects.toThrow("keeps running");
  });
});
