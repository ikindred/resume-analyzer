import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queue/boss", () => ({ getBoss: vi.fn() }));
vi.mock("@/lib/settings/settings", () => ({ loadEffectiveEnv: vi.fn(async () => process.env) }));
vi.mock("@/lib/rag/jobRequirements", () => ({ embedJobRequirements: vi.fn() }));
vi.mock("@/lib/llm/embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm/embeddings")>()),
  embedTexts: vi.fn(),
}));

import { embedTexts } from "@/lib/llm/embeddings";
import { getBoss } from "@/lib/queue/boss";
import { SCREEN_QUEUE } from "@/lib/queue/jobs";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { resolvePoolEntries, startPoolRun } from "@/lib/talent/addToJob";
import { fakeDb, fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "11111111-1111-4111-8111-111111111111";
const RUN = "33333333-3333-4333-8333-333333333333";
const SELECTION = { provider: "anthropic", model: "claude-sonnet-5-5" };

const entryRow = (id: string, over: Record<string, unknown> = {}) => ({
  candidate_id: id,
  active: true,
  on_job: false,
  resume_id: `res-${id}`,
  file_name: `${id}.pdf`,
  file_sha256: `sha-${id}`,
  ...over,
});

describe("resolvePoolEntries", () => {
  it("keeps the latest indexed resume of eligible applicants and says why it skipped the rest", async () => {
    const { db, calls } = fakeDb(() => [
      entryRow("ok"),
      entryRow("old", { active: false }),
      entryRow("dup", { on_job: true }),
      entryRow("raw", { resume_id: null, file_name: null, file_sha256: null }),
    ]);

    const result = await resolvePoolEntries(db, JOB, ["ok", "old", "dup", "raw", "ghost", "ok"]);

    expect(result.entries).toEqual([
      { candidateId: "ok", resumeId: "res-ok", fileName: "ok.pdf", fileSha256: "sha-ok" },
    ]);
    expect(result.skipped).toEqual([
      { candidateId: "old", reason: "expired" },
      { candidateId: "dup", reason: "already_on_job" },
      { candidateId: "raw", reason: "not_indexed" },
      { candidateId: "ghost", reason: "not_found" },
    ]);
    // Duplicate ids collapse before the query; the SQL only reads indexed resumes.
    expect(calls[0].values).toEqual([["ok", "old", "dup", "raw", "ghost"], JOB]);
    expect(calls[0].text).toContain("embedding_model IS NOT NULL");
  });
});

describe("startPoolRun", () => {
  const send = vi.fn();

  const handler =
    (over: { job?: boolean; status?: string; requirements?: number; rows?: unknown[] } = {}): RowHandler =>
    (call, index) => {
      if (call.text.includes("FROM job_descriptions j WHERE j.id")) {
        return over.job === false
          ? []
          : [{ status: over.status ?? "open", requirements_version: 2, n: over.requirements ?? 3 }];
      }
      if (call.text.includes("LEFT JOIN LATERAL")) return over.rows ?? [entryRow("a"), entryRow("b")];
      if (call.text.includes("INSERT INTO screening_runs")) return [{ id: RUN }];
      if (call.text.includes("INSERT INTO run_files")) return [{ id: `file-${index}` }];
      return [];
    };

  beforeEach(() => {
    vi.resetAllMocks();
    send.mockResolvedValue("job-id");
    vi.mocked(getBoss).mockResolvedValue({ send } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("creates one run with a byte-less file per candidate and queues one job each, with no embedding call", async () => {
    const { pool, calls } = fakePool(handler());

    const result = await startPoolRun(pool, { jobId: JOB, candidateIds: ["a", "b"], selection: SELECTION });

    expect(result).toMatchObject({ ok: true, runId: RUN, jobId: JOB, total: 2, skipped: [] });

    const run = calls.find((c) => c.text.includes("INSERT INTO screening_runs"))!;
    // The run snapshots the job's current requirements version (2 here).
    expect(run.values).toEqual([JOB, "anthropic", expect.any(String), "claude-sonnet-5-5", expect.any(String), 2, 2]);

    const files = calls.filter((c) => c.text.includes("INSERT INTO run_files"));
    expect(files).toHaveLength(2);
    expect(files[0].text).toContain("resume_id");
    expect(files[0].text).not.toContain("content");
    expect(files[0].values).toEqual([RUN, "a.pdf", "sha-a", "res-a"]);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(SCREEN_QUEUE, { runFileId: expect.any(String) });

    // The job's own requirement embeddings are completed once; no candidate text is ever embedded.
    expect(embedJobRequirements).toHaveBeenCalledTimes(1);
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("reports who was skipped and still runs the rest", async () => {
    const { pool } = fakePool(handler({ rows: [entryRow("a"), entryRow("b", { on_job: true })] }));
    const result = await startPoolRun(pool, { jobId: JOB, candidateIds: ["a", "b"], selection: SELECTION });
    expect(result).toMatchObject({ ok: true, total: 1, skipped: [{ candidateId: "b", reason: "already_on_job" }] });
  });

  it("404s an unknown job and 400s a job with no requirements, before storing anything", async () => {
    const missing = fakePool(handler({ job: false }));
    expect(await startPoolRun(missing.pool, { jobId: JOB, candidateIds: ["a"], selection: SELECTION })).toMatchObject({
      ok: false,
      status: 404,
    });

    const empty = fakePool(handler({ requirements: 0 }));
    expect(await startPoolRun(empty.pool, { jobId: JOB, candidateIds: ["a"], selection: SELECTION })).toMatchObject({
      ok: false,
      status: 400,
    });
    const closed = fakePool(handler({ status: "closed" }));
    expect(await startPoolRun(closed.pool, { jobId: JOB, candidateIds: ["a"], selection: SELECTION })).toMatchObject({
      ok: false,
      status: 400,
      error: expect.stringContaining("Only open jobs"),
    });
    [missing, empty, closed].forEach(({ calls }) => {
      expect(calls.some((c) => c.text.includes("INSERT INTO screening_runs"))).toBe(false);
    });
  });

  it("400s with the skip reasons when nobody can be added", async () => {
    const { pool, calls } = fakePool(handler({ rows: [entryRow("a", { active: false })] }));

    const result = await startPoolRun(pool, { jobId: JOB, candidateIds: ["a"], selection: SELECTION });

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "No one could be added to this job.",
      skipped: [{ candidateId: "a", reason: "expired" }],
    });
    expect(calls.some((c) => c.text.includes("INSERT INTO screening_runs"))).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects a model outside the allowlist before any write", async () => {
    const { pool, calls } = fakePool(handler());
    await expect(
      startPoolRun(pool, { jobId: JOB, candidateIds: ["a"], selection: { provider: "openai", model: "gpt-9" } }),
    ).rejects.toThrow();
    expect(calls.some((c) => c.text.includes("INSERT INTO"))).toBe(false);
  });

  it("deletes the run when it cannot be queued, and rethrows", async () => {
    send.mockRejectedValue(new Error("queue down"));
    const { pool, calls } = fakePool(handler());

    await expect(startPoolRun(pool, { jobId: JOB, candidateIds: ["a"], selection: SELECTION })).rejects.toThrow(
      "queue down",
    );
    expect(calls.some((c) => c.text.includes("DELETE FROM screening_runs"))).toBe(true);
  });
});
