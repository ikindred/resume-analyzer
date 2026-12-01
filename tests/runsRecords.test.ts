import { describe, expect, it } from "vitest";
import { replaceCriterionScores } from "@/lib/records/criterionScores";
import {
  createRun,
  deleteRun,
  failRunFile,
  finishRunFile,
  getActiveRunId,
  getLatestDoneRunId,
  getRun,
  getRunFileJob,
  insertRunFiles,
  markRunRunning,
} from "@/lib/records/runs";
import { fakeDb, fakePool } from "./helpers/fakeDb";

describe("runs records", () => {
  it("createRun stores the models and the file total", async () => {
    const { db, calls } = fakeDb(() => [{ id: "run-1" }]);
    const id = await createRun(db, {
      jobDescriptionId: "job-1",
      provider: "anthropic",
      extractModel: "claude-haiku-5-5",
      judgeModel: "claude-sonnet-5-5",
      embeddingModel: "text-embedding-3-small",
      total: 20,
      requirementsVersion: 3,
    });
    expect(id).toBe("run-1");
    expect(calls[0].values).toEqual([
      "job-1",
      "anthropic",
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
      "text-embedding-3-small",
      20,
      3,
    ]);
  });

  it("insertRunFiles returns ids in input order and passes the bytes", async () => {
    const { db, calls } = fakeDb((_call, i) => [{ id: `f${i}` }]);
    const content = Buffer.from("pdf");
    const ids = await insertRunFiles(db, "run-1", [
      { fileName: "a.pdf", fileSha256: "h1", content },
      { fileName: "b.pdf", fileSha256: "h2", content },
    ]);
    expect(ids).toEqual(["f0", "f1"]);
    expect(calls[0].values).toEqual(["run-1", "a.pdf", "h1", content]);
  });

  it("deleteRun removes the run row (files cascade)", async () => {
    const { db, calls } = fakeDb();
    await deleteRun(db, "run-1");
    expect(calls[0].text).toContain("DELETE FROM screening_runs");
  });

  it("markRunRunning only moves a queued run", async () => {
    const { db, calls } = fakeDb();
    await markRunRunning(db, "run-1");
    expect(calls[0].text).toContain("status = 'queued'");
  });

  it("getRunFileJob maps the joined row and returns null when missing", async () => {
    const row = {
      id: "f1",
      run_id: "run-1",
      file_name: "a.pdf",
      status: "queued",
      content: Buffer.from("x"),
      job_description_id: "job-1",
      provider: "openai",
      extract_model: "gpt-4o-mini",
      judge_model: "gpt-4o",
    };
    expect(await getRunFileJob(fakeDb(() => [row]).db, "f1")).toMatchObject({
      id: "f1",
      runId: "run-1",
      jobDescriptionId: "job-1",
      judgeModel: "gpt-4o",
    });
    expect(await getRunFileJob(fakeDb().db, "nope")).toBeNull();
  });
});

describe("finishRunFile", () => {
  it("settles a queued file as done and bumps `completed` once", async () => {
    const { db, calls } = fakeDb((call) => (call.text.includes("UPDATE run_files") ? [{ run_id: "run-1" }] : []));

    const changed = await finishRunFile(db, "f1", { status: "done", applicationId: "app-1" });

    expect(changed).toBe(true);
    expect(calls[0].text).toContain("status = 'queued'");
    expect(calls[0].text).toContain("content = NULL");
    expect(calls[0].values).toEqual(["f1", "done", null, "app-1"]);
    expect(calls[1].values).toEqual(["run-1", 1, 0]);
    expect(calls[1].text).toContain("'failed' ELSE 'done'");
  });

  it("settles a failed file with a truncated error and bumps `failed`", async () => {
    const { db, calls } = fakeDb((call) => (call.text.includes("UPDATE run_files") ? [{ run_id: "run-1" }] : []));

    await finishRunFile(db, "f1", { status: "failed", error: "x".repeat(500) });

    expect((calls[0].values[2] as string).length).toBe(300);
    expect(calls[0].values[3]).toBeNull();
    expect(calls[1].values).toEqual(["run-1", 0, 1]);
  });

  it("does nothing, and reports false, when the file was already settled (a retry)", async () => {
    const { db, calls } = fakeDb(() => []);
    expect(await finishRunFile(db, "f1", { status: "done", applicationId: "app-1" })).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("failRunFile runs in one transaction", async () => {
    const { pool, statements } = fakePool((call) => (call.text.includes("UPDATE run_files") ? [{ run_id: "r" }] : []));
    await failRunFile(pool, "f1", "boom");
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().slice(-1)[0]).toBe("COMMIT");
  });
});

describe("getLatestDoneRunId", () => {
  it("looks for the newest finished run of the job", async () => {
    const { db, calls } = fakeDb(() => [{ id: "run-4" }]);
    expect(await getLatestDoneRunId(db, "job-1")).toBe("run-4");
    expect(calls[0].values).toEqual(["job-1"]);
    expect(calls[0].text).toContain("status = 'done'");
    expect(calls[0].text).toContain("ORDER BY created_at DESC");
  });

  it("answers null for a job with no finished run", async () => {
    const { db } = fakeDb(() => []);
    expect(await getLatestDoneRunId(db, "job-1")).toBeNull();
  });
});

describe("getActiveRunId", () => {
  it("looks for the newest unfinished run of the job", async () => {
    const { db, calls } = fakeDb(() => [{ id: "run-9" }]);
    expect(await getActiveRunId(db, "job-1")).toBe("run-9");
    expect(calls[0].values).toEqual(["job-1"]);
    expect(calls[0].text).toContain("status IN ('queued', 'running')");
    expect(calls[0].text).toContain("ORDER BY created_at DESC");
  });

  it("answers null when every run of the job has finished", async () => {
    const { db } = fakeDb(() => []);
    expect(await getActiveRunId(db, "job-1")).toBeNull();
  });
});

describe("getRun", () => {
  it("returns null for an unknown run", async () => {
    expect(await getRun(fakeDb().db, "nope")).toBeNull();
  });

  it("sums the cost as a number and tolerates a run without usage rows", async () => {
    const base = {
      id: "run-1",
      job_description_id: "job-1",
      status: "done",
      total: 1,
      completed: 1,
      failed: 0,
      error: null,
      provider: "openai",
      extract_model: "gpt-4o-mini",
      judge_model: "gpt-4o-mini",
      embedding_model: "text-embedding-3-small",
      started_at: null,
      finished_at: null,
      created_at: new Date(0),
    };
    const withCost = await getRun(
      fakeDb((c) => (c.text.includes("FROM screening_runs r") ? [{ ...base, cost_usd: "0.012345" }] : [])).db,
      "run-1",
    );
    expect(withCost?.costUsd).toBeCloseTo(0.012345);

    const noCost = await getRun(
      fakeDb((c) => (c.text.includes("FROM screening_runs r") ? [{ ...base, cost_usd: null }] : [])).db,
      "run-1",
    );
    expect(noCost?.costUsd).toBe(0);
    expect(noCost?.files).toEqual([]);
  });
});

describe("replaceCriterionScores", () => {
  it("deletes the old ratings, then inserts one row per requirement with a bigint[] of chunk ids", async () => {
    const { db, calls } = fakeDb();
    await replaceCriterionScores(db, "app-1", [
      { requirementId: "r1", rating: 4, confidence: 0.9, evidenceChunkIds: [11, 12], rationale: "a" },
      { requirementId: "r2", rating: 1, confidence: 1, evidenceChunkIds: [], rationale: "b" },
    ]);

    expect(calls[0].text).toContain("DELETE FROM criterion_scores");
    expect(calls[1].text).toContain("::bigint[]");
    expect(calls[1].values).toEqual(["app-1", "r1", 4, 0.9, [11, 12], "a", "r2", 1, 1, [], "b"]);
  });

  it("only deletes when there is nothing to insert", async () => {
    const { db, calls } = fakeDb();
    await replaceCriterionScores(db, "app-1", []);
    expect(calls).toHaveLength(1);
  });
});
