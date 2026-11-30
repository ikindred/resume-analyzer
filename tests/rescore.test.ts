import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/queue/boss", () => ({ getBoss: vi.fn() }));
vi.mock("@/lib/settings/settings", () => ({ loadEffectiveEnv: vi.fn(async () => process.env) }));
vi.mock("@/lib/llm/embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm/embeddings")>()),
  embedTexts: vi.fn(),
}));

import { embedTexts } from "@/lib/llm/embeddings";
import { getBoss } from "@/lib/queue/boss";
import { SCREEN_QUEUE } from "@/lib/queue/jobs";
import { findStaleEntries, startRescoreRun } from "@/lib/screening/rescore";
import { fakeDb, fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "11111111-1111-4111-8111-111111111111";
const RUN = "33333333-3333-4333-8333-333333333333";
const SELECTION = { provider: "anthropic", model: "claude-sonnet-5-5" };

const stale = (id: string) => ({
  application_id: `app-${id}`,
  resume_id: `res-${id}`,
  file_name: `${id}.pdf`,
  file_sha256: `sha-${id}`,
});

describe("findStaleEntries", () => {
  it("picks scored applications on an older version and uses each one's own resume", async () => {
    const { db, calls } = fakeDb(() => [stale("a"), stale("b")]);

    const entries = await findStaleEntries(db, JOB);

    expect(entries).toEqual([
      { applicationId: "app-a", resumeId: "res-a", fileName: "a.pdf", fileSha256: "sha-a" },
      { applicationId: "app-b", resumeId: "res-b", fileName: "b.pdf", fileSha256: "sha-b" },
    ]);
    const [{ text, values }] = calls;
    expect(values).toEqual([JOB]);
    // NULL = scored before versioning = version 1.
    expect(text).toContain("COALESCE(a.requirements_version, 1) < j.requirements_version");
    expect(text).toContain("a.rank_score IS NOT NULL");
    expect(text).toContain("JOIN resumes r ON r.id = a.resume_id");
    expect(text).toContain("embedding_model IS NOT NULL");
    expect(text).toContain("retain_until");
  });
});

describe("startRescoreRun", () => {
  const send = vi.fn();

  const handler =
    (over: { job?: boolean; status?: string; requirements?: number; rows?: unknown[] } = {}): RowHandler =>
    (call, index) => {
      if (call.text.includes("FROM job_descriptions j WHERE j.id")) {
        return over.job === false
          ? []
          : [{ status: over.status ?? "open", requirements_version: 3, n: over.requirements ?? 4 }];
      }
      if (call.text.includes("JOIN resumes r ON r.id = a.resume_id")) return over.rows ?? [stale("a"), stale("b")];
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

  it("queues a judge-only run on the current version: byte-less files, no embedding call", async () => {
    const { pool, calls } = fakePool(handler());

    const result = await startRescoreRun(pool, JOB, SELECTION);

    expect(result).toEqual({ ok: true, runId: RUN, jobId: JOB, total: 2 });

    const run = calls.find((c) => c.text.includes("INSERT INTO screening_runs"))!;
    expect(run.values).toEqual([JOB, "anthropic", expect.any(String), "claude-sonnet-5-5", expect.any(String), 2, 3]);

    const files = calls.filter((c) => c.text.includes("INSERT INTO run_files"));
    expect(files).toHaveLength(2);
    expect(files[0].text).toContain("resume_id");
    expect(files[0].text).not.toContain("content");
    expect(files[0].values).toEqual([RUN, "a.pdf", "sha-a", "res-a"]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(SCREEN_QUEUE, { runFileId: expect.any(String) });

    // The only embedding work is the no-op "complete missing requirement embeddings" read.
    expect(embedTexts).not.toHaveBeenCalled();
  });

  it("400s when nothing is stale, and refuses an archived job, before storing anything", async () => {
    const none = fakePool(handler({ rows: [] }));
    expect(await startRescoreRun(none.pool, JOB, SELECTION)).toEqual({
      ok: false,
      status: 400,
      error: "No stale scores to refresh.",
    });

    const archived = fakePool(handler({ status: "archived" }));
    expect(await startRescoreRun(archived.pool, JOB, SELECTION)).toMatchObject({ ok: false, status: 400 });

    const empty = fakePool(handler({ requirements: 0 }));
    expect(await startRescoreRun(empty.pool, JOB, SELECTION)).toMatchObject({ ok: false, status: 400 });

    [none, archived, empty].forEach(({ calls }) => {
      expect(calls.some((c) => c.text.includes("INSERT INTO screening_runs"))).toBe(false);
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("404s an unknown job", async () => {
    const { pool } = fakePool(handler({ job: false }));
    expect(await startRescoreRun(pool, JOB, SELECTION)).toMatchObject({ ok: false, status: 404 });
  });

  it("rejects a model outside the allowlist before any write", async () => {
    const { pool, calls } = fakePool(handler());
    await expect(startRescoreRun(pool, JOB, { provider: "openai", model: "gpt-9" })).rejects.toThrow();
    expect(calls.some((c) => c.text.includes("INSERT INTO"))).toBe(false);
  });

  it("drops the run when it cannot be queued, and rethrows", async () => {
    send.mockRejectedValue(new Error("queue down"));
    const { pool, calls } = fakePool(handler());

    await expect(startRescoreRun(pool, JOB, SELECTION)).rejects.toThrow("queue down");
    expect(calls.some((c) => c.text.includes("DELETE FROM screening_runs"))).toBe(true);
  });
});
