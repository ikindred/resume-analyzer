import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/talent/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/talent/search")>()),
  searchPool: vi.fn(),
}));
vi.mock("@/lib/talent/addToJob", () => ({ startPoolRun: vi.fn() }));

import { POST as addToJob } from "@/app/api/talent-pool/add/route";
import { POST as search } from "@/app/api/talent-pool/search/route";
import { getPool } from "@/lib/db";
import { LlmSelectionError } from "@/lib/llm/errors";
import { startPoolRun } from "@/lib/talent/addToJob";
import { JobNotFoundError, JobNotIndexedError, searchPool } from "@/lib/talent/search";
import { fakePool } from "./helpers/fakeDb";

const JOB = "11111111-1111-4111-8111-111111111111";
const CAND = "22222222-2222-4222-8222-222222222222";

const post = (path: string, body: unknown) =>
  new Request(`http://localhost/api/talent-pool/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const error = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getPool).mockReturnValue(fakePool().pool);
});

describe("POST /api/talent-pool/search", () => {
  it("400s on a body that is not JSON, and when there is neither a query nor a job", async () => {
    expect((await search(post("search", "not json"))).status).toBe(400);

    const res = await search(post("search", { query: "   " }));
    expect(res.status).toBe(400);
    expect(await error(res)).toContain("pick a job");
    expect(searchPool).not.toHaveBeenCalled();
  });

  it("400s on a bad job id or an out-of-range filter", async () => {
    expect((await search(post("search", { query: "react", jobId: "nope" }))).status).toBe(400);
    expect((await search(post("search", { query: "react", filters: { minYears: -1 } }))).status).toBe(400);
    const tooMany = Array.from({ length: 11 }, (_, i) => `skill${i}`);
    expect((await search(post("search", { query: "react", filters: { skills: tooMany } }))).status).toBe(400);
  });

  it("returns the hits for a free-text query, passing the trimmed query and filters on", async () => {
    vi.mocked(searchPool).mockResolvedValue([{ candidateId: CAND } as never]);

    const res = await search(post("search", { query: "  react payments ", filters: { minYears: 3 } }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [{ candidateId: CAND }] });
    expect(searchPool).toHaveBeenCalledWith(expect.anything(), {
      query: "react payments",
      filters: { minYears: 3 },
    });
  });

  it("accepts a job with no query (match against the job)", async () => {
    vi.mocked(searchPool).mockResolvedValue([]);
    expect((await search(post("search", { query: "", jobId: JOB }))).status).toBe(200);
  });

  it("maps an unknown job to 400 (a 404 would read as 'endpoint missing') and an unindexed job to 409", async () => {
    vi.mocked(searchPool).mockRejectedValueOnce(new JobNotFoundError());
    expect((await search(post("search", { query: "", jobId: JOB }))).status).toBe(400);

    vi.mocked(searchPool).mockRejectedValueOnce(new JobNotIndexedError());
    expect((await search(post("search", { query: "", jobId: JOB }))).status).toBe(409);
  });

  it("answers 500 without leaking the cause", async () => {
    vi.mocked(searchPool).mockRejectedValue(new Error("password=hunter2 refused"));
    const res = await search(post("search", { query: "react" }));
    expect(res.status).toBe(500);
    expect(await error(res)).not.toContain("hunter2");
  });
});

describe("POST /api/talent-pool/add", () => {
  it("400s on a bad body: no ids, more than 20, or a non-uuid", async () => {
    expect((await addToJob(post("add", { jobId: JOB, candidateIds: [] }))).status).toBe(400);
    expect((await addToJob(post("add", { jobId: JOB, candidateIds: ["x"] }))).status).toBe(400);
    const many = Array.from({ length: 21 }, () => CAND);
    expect((await addToJob(post("add", { jobId: JOB, candidateIds: many }))).status).toBe(400);
    expect(startPoolRun).not.toHaveBeenCalled();
  });

  it("starts the run and answers 202 with the run id and what was skipped", async () => {
    vi.mocked(startPoolRun).mockResolvedValue({
      ok: true,
      runId: "run-1",
      jobId: JOB,
      total: 1,
      skipped: [{ candidateId: "x", reason: "expired" }],
    });

    const res = await addToJob(
      post("add", { jobId: JOB, candidateIds: [CAND], model: "claude-haiku-5-5", provider: "anthropic" }),
    );

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({
      runId: "run-1",
      jobId: JOB,
      total: 1,
      skipped: [{ candidateId: "x", reason: "expired" }],
    });
    expect(startPoolRun).toHaveBeenCalledWith(expect.anything(), {
      jobId: JOB,
      candidateIds: [CAND],
      selection: { provider: "anthropic", model: "claude-haiku-5-5" },
    });
  });

  it("passes a refusal through with its status and the skip reasons", async () => {
    vi.mocked(startPoolRun).mockResolvedValue({
      ok: false,
      status: 400,
      error: "No one could be added to this job.",
      skipped: [{ candidateId: CAND, reason: "already_on_job" }],
    });

    const res = await addToJob(post("add", { jobId: JOB, candidateIds: [CAND] }));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "No one could be added to this job.",
      skipped: [{ candidateId: CAND, reason: "already_on_job" }],
    });
  });

  it("400s on a model outside the allowlist", async () => {
    vi.mocked(startPoolRun).mockRejectedValue(new LlmSelectionError("Model gpt-9 is not allowed."));
    const res = await addToJob(post("add", { jobId: JOB, candidateIds: [CAND], model: "gpt-9" }));
    expect(res.status).toBe(400);
  });
});
