import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/structured", () => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/records/runs", () => ({
  getRunFileJob: vi.fn(),
  markRunRunning: vi.fn(),
  failRunFile: vi.fn(),
  finishRunFile: vi.fn(),
}));
vi.mock("@/lib/records/ingest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/records/ingest")>()),
  loadOrReadResume: vi.fn(),
  persistResume: vi.fn(),
}));
vi.mock("@/lib/screening/analyzeResumeText", () => ({ extractResumeBody: vi.fn() }));
vi.mock("@/lib/screening/visionName", () => ({ applyVisionName: vi.fn() }));
vi.mock("@/lib/rag/embedResume", () => ({ embedResume: vi.fn() }));
vi.mock("@/lib/rag/jobRequirements", () => ({ embedJobRequirements: vi.fn() }));
vi.mock("@/lib/rag/retrieve", () => ({ retrieveEvidence: vi.fn() }));
vi.mock("@/lib/records/applications", () => ({
  ensureApplication: vi.fn(),
  upsertApplication: vi.fn(),
}));
vi.mock("@/lib/records/criterionScores", () => ({ replaceCriterionScores: vi.fn() }));

import { invokeStructured } from "@/lib/llm/structured";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { embedResume } from "@/lib/rag/embedResume";
import { retrieveEvidence } from "@/lib/rag/retrieve";
import { ensureApplication, upsertApplication } from "@/lib/records/applications";
import { replaceCriterionScores } from "@/lib/records/criterionScores";
import { loadOrReadResume, persistResume } from "@/lib/records/ingest";
import { failRunFile, finishRunFile, getRunFileJob, markRunRunning } from "@/lib/records/runs";
import { extractResumeBody } from "@/lib/screening/analyzeResumeText";
import { handleScreenJob, screenRunFile } from "@/lib/screening/runScreening";
import { applyVisionName } from "@/lib/screening/visionName";
import { fakePool, type RowHandler } from "./helpers/fakeDb";

const FILE = "44444444-4444-4444-8444-444444444444";

const invoke = vi.mocked(invokeStructured);
const getJob = vi.mocked(getRunFileJob);
const read = vi.mocked(loadOrReadResume);
const persist = vi.mocked(persistResume);
const extract = vi.mocked(extractResumeBody);
const retrieve = vi.mocked(retrieveEvidence);
const upsert = vi.mocked(upsertApplication);
const replaceScores = vi.mocked(replaceCriterionScores);
const finish = vi.mocked(finishRunFile);
const fail = vi.mocked(failRunFile);

const job = (over: Record<string, unknown> = {}) => ({
  id: FILE,
  runId: "run-1",
  fileName: "jane.pdf",
  status: "queued" as const,
  content: Buffer.from("pdf"),
  resumeId: null as string | null,
  jobDescriptionId: "job-1",
  requirementsVersion: 3 as number | null,
  provider: "anthropic",
  extractModel: "claude-haiku-5-5",
  judgeModel: "claude-sonnet-5-5",
  ...over,
});

const REQUIREMENTS = [
  { id: "r-react", label: "React experience", kind: "must", weight: 5, min_value: null, version: 3 },
  { id: "r-yoe", label: "At least 5 years of experience", kind: "yoe", weight: 4, min_value: 5, version: 3 },
  { id: "r-aws", label: "AWS", kind: "nice", weight: 2, min_value: null, version: 3 },
];

const noCriteria = { maxCompanies: null, maxGapMonthsAfterCompany: null };
let criteria: Record<string, unknown> = noCriteria;
let facts: Record<string, unknown> = { totalYears: 4, companyCount: 2, gaps: [], longestGapMonths: 0 };
let requirements: unknown[] = REQUIREMENTS;

const handler: RowHandler = (call) => {
  if (call.text.includes("FROM job_requirements")) return requirements;
  if (call.text.includes("SELECT criteria FROM job_descriptions")) return [{ criteria }];
  if (call.text.includes("SELECT facts FROM resumes")) return [{ facts }];
  return [];
};

const chunks = [
  { id: 11, section: "experience", ordinal: 1, content: "Built React apps.", tag: "exp-1" },
  { id: 12, section: "skills", ordinal: 2, content: "React, TypeScript", tag: "skills" },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  criteria = noCriteria;
  facts = { totalYears: 4, companyCount: 2, gaps: [], longestGapMonths: 0 };
  requirements = REQUIREMENTS;

  getJob.mockResolvedValue(job());
  read.mockResolvedValue({
    ok: true,
    kind: "pdf",
    sha256: "sha",
    text: "resume text",
    ocr: false,
    buffer: Buffer.from("pdf"),
    cached: null,
  });
  extract.mockResolvedValue({ candidateName: "Jane" } as never);
  vi.mocked(applyVisionName).mockImplementation(async (_loaded, analysis) => analysis);
  persist.mockResolvedValue({ persisted: true, candidateId: "cand-1", resumeId: "res-1", deduped: false });
  vi.mocked(ensureApplication).mockResolvedValue({ id: "app-1" });
  upsert.mockResolvedValue({ id: "app-1" });
  retrieve.mockImplementation(async (_db, input) => (input.requirementId === "r-react" ? chunks : []));
  invoke.mockImplementation((async (req: { ctx: { operation: string } }) =>
    req.ctx.operation === "judge"
      ? { data: { rating: 5, confidence: 0.9, chunkIds: [11, 999], rationale: "Four years of React." }, usage: null }
      : { data: { strengths: ["Strong React [exp-1]"], concerns: ["No AWS"], fit: "moderate" }, usage: null }) as never);
});

describe("screenRunFile", () => {
  it("skips a file that is gone or already settled, without touching the run", async () => {
    const { pool } = fakePool(handler);
    getJob.mockResolvedValueOnce(null);
    expect(await screenRunFile(pool, FILE)).toEqual({ status: "skipped" });

    getJob.mockResolvedValueOnce(job({ status: "done" }));
    expect(await screenRunFile(pool, FILE)).toEqual({ status: "skipped" });
    expect(vi.mocked(markRunRunning)).not.toHaveBeenCalled();
  });

  it("retrieves, judges, ranks in code, saves and settles the file", async () => {
    const { pool } = fakePool(handler);

    const outcome = await screenRunFile(pool, FILE);

    expect(outcome).toEqual({ status: "done", applicationId: "app-1" });
    expect(vi.mocked(markRunRunning)).toHaveBeenCalledWith(pool, "run-1");

    // The extract call uses the run's extract model, the judge calls its judge model.
    expect(extract).toHaveBeenCalledWith(
      "resume text",
      expect.objectContaining({ provider: "anthropic", model: "claude-haiku-5-5", runId: "run-1" }),
    );
    expect(vi.mocked(embedResume)).toHaveBeenCalledWith(pool, "res-1", { ctx: { runId: "run-1" } });
    expect(vi.mocked(embedJobRequirements)).toHaveBeenCalledWith(pool, "job-1");

    // `yoe` is judged in code: retrieval and the model only see the other two requirements.
    expect(retrieve.mock.calls.map((c) => c[1].requirementId).sort()).toEqual(["r-aws", "r-react"]);
    const operations = invoke.mock.calls.map((c) => (c[0] as { ctx: { operation: string } }).ctx);
    expect(operations.map((c) => c.operation).sort()).toEqual(["judge", "summary"]);
    expect(operations[0]).toMatchObject({
      selection: { provider: "anthropic", model: "claude-sonnet-5-5" },
      runId: "run-1",
      applicationId: "app-1",
    });

    // react 5 (w5), yoe 4/5 years -> 4 (w4), aws no evidence -> 1 (w2): (5 + 3 + 0) / 11.
    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        candidateId: "cand-1",
        jobDescriptionId: "job-1",
        resumeId: "res-1",
        runId: "run-1",
        rankScore: 72.7,
        gated: false,
        // Stamped with the version the run judged against, so a later requirement edit makes it stale.
        requirementsVersion: 3,
        summary: expect.objectContaining({ version: 2, strengths: ["Strong React [exp-1]"], fit: "moderate" }),
      }),
    );
    expect(finish).toHaveBeenCalledWith(expect.anything(), FILE, { status: "done", applicationId: "app-1" });
  });

  it("stores only chunk ids that were retrieved for that resume (hallucinated ids are dropped)", async () => {
    const { pool } = fakePool(handler);
    await screenRunFile(pool, FILE);

    const rows = replaceScores.mock.calls[0][2];
    expect(rows.map((r) => r.requirementId)).toEqual(["r-react", "r-yoe", "r-aws"]);
    expect(rows[0].evidenceChunkIds).toEqual([11]);
    const retrievedIds = new Set(chunks.map((c) => c.id));
    rows.forEach((r) => r.evidenceChunkIds.forEach((id) => expect(retrievedIds.has(id)).toBe(true)));
    // The yoe and no-evidence rows cite nothing.
    expect(rows[1].evidenceChunkIds).toEqual([]);
    expect(rows[2]).toMatchObject({ rating: 1, evidenceChunkIds: [] });
  });

  it("creates the application before judging, so every model call carries its id", async () => {
    const { pool } = fakePool(handler);
    await screenRunFile(pool, FILE);
    const ensureOrder = vi.mocked(ensureApplication).mock.invocationCallOrder[0];
    expect(ensureOrder).toBeLessThan(retrieve.mock.invocationCallOrder[0]);
    expect(ensureOrder).toBeLessThan(invoke.mock.invocationCallOrder[0]);
  });

  it("gates the candidate when a facts gate fails, whatever the ratings", async () => {
    criteria = { maxCompanies: 1, maxGapMonthsAfterCompany: null };
    facts = { totalYears: 9, companyCount: 3, gaps: [], longestGapMonths: 0 };
    const { pool } = fakePool(handler);

    await screenRunFile(pool, FILE);

    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        gated: true,
        summary: expect.objectContaining({ gates: { failed: [expect.stringContaining("3 companies")], unknown: [] } }),
      }),
    );
  });

  it("judges many requirements in batches of 8, not one model call each", async () => {
    requirements = Array.from({ length: 20 }, (_, i) => ({
      id: `r-${i}`,
      label: `Skill ${i}`,
      kind: "must",
      weight: 3,
      min_value: null,
      version: 3,
    }));
    retrieve.mockImplementation(async () => chunks);
    invoke.mockImplementation((async (req: { user: string; ctx: { operation: string } }) => {
      if (req.ctx.operation === "summary") {
        return { data: { strengths: [], concerns: [], fit: "moderate" }, usage: null };
      }
      const count = (req.user.match(/^Requirement \d+ \(/gm) ?? []).length;
      return {
        data: {
          judgements: Array.from({ length: count }, (_, i) => ({
            requirement: i + 1,
            rating: 4,
            confidence: 0.8,
            chunkIds: [11],
            rationale: "ok",
          })),
        },
        usage: null,
      };
    }) as never);
    const { pool } = fakePool(handler);

    expect(await screenRunFile(pool, FILE)).toEqual({ status: "done", applicationId: "app-1" });

    const judgeCalls = invoke.mock.calls.filter((c) => (c[0] as { ctx: { operation: string } }).ctx.operation === "judge");
    expect(judgeCalls).toHaveLength(3); // 8 + 8 + 4
    expect(replaceScores.mock.calls[0][2]).toHaveLength(20);
    expect(replaceScores.mock.calls[0][2].every((s) => s.rating === 4)).toBe(true);
  });

  it("gates a candidate whose must-have is rated 2 or lower", async () => {
    invoke.mockImplementation((async (req: { ctx: { operation: string } }) =>
      req.ctx.operation === "judge"
        ? { data: { rating: 2, confidence: 0.5, chunkIds: [11], rationale: "Weak." }, usage: null }
        : { data: { strengths: [], concerns: [] }, usage: null }) as never);
    const { pool } = fakePool(handler);

    await screenRunFile(pool, FILE);

    expect(upsert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ gated: true }));
  });

  it("still finishes when the narrative summary fails", async () => {
    invoke.mockImplementation((async (req: { ctx: { operation: string } }) => {
      if (req.ctx.operation === "summary") throw new Error("summary down");
      return { data: { rating: 4, confidence: 0.8, chunkIds: [11], rationale: "ok" }, usage: null };
    }) as never);
    const { pool } = fakePool(handler);

    expect(await screenRunFile(pool, FILE)).toEqual({ status: "done", applicationId: "app-1" });
    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ summary: expect.objectContaining({ strengths: [], concerns: [] }) }),
    );
  });

  it("reuses a stored resume instead of extracting it again", async () => {
    read.mockResolvedValue({
      ok: true,
      kind: "pdf",
      sha256: "sha",
      text: "stored text",
      ocr: false,
      buffer: null,
      cached: { extracted: { candidateName: "Jane" } } as never,
    });
    const { pool } = fakePool(handler);

    await screenRunFile(pool, FILE);

    expect(extract).not.toHaveBeenCalled();
    expect(vi.mocked(embedResume)).toHaveBeenCalled();
  });

  it.each([
    ["the stored file is gone", { content: null }, "no longer available"],
    ["the run's provider is unknown", { provider: "bogus" }, "unsupported provider"],
  ])("fails the file, without retrying, when %s", async (_name, over, message) => {
    getJob.mockResolvedValue(job(over));
    const { pool } = fakePool(handler);

    const outcome = await screenRunFile(pool, FILE);

    expect(outcome).toMatchObject({ status: "failed", error: expect.stringContaining(message) });
    expect(fail).toHaveBeenCalledWith(pool, FILE, expect.stringContaining(message));
    expect(extract).not.toHaveBeenCalled();
  });

  it("fails the file when the job has no requirements", async () => {
    requirements = [];
    const { pool } = fakePool(handler);
    expect(await screenRunFile(pool, FILE)).toMatchObject({ status: "failed" });
    expect(extract).not.toHaveBeenCalled();
  });

  it("fails the file with the reader's message when the resume cannot be read", async () => {
    read.mockResolvedValue({ ok: false, status: 400, error: "This PDF is password-protected." });
    const { pool } = fakePool(handler);

    expect(await screenRunFile(pool, FILE)).toEqual({ status: "failed", error: "This PDF is password-protected." });
    expect(extract).not.toHaveBeenCalled();
  });

  it("throws (so pg-boss retries) on a transient failure and leaves the file queued", async () => {
    vi.mocked(embedResume).mockRejectedValue(new Error("embedding api down"));
    const { pool } = fakePool(handler);

    await expect(screenRunFile(pool, FILE)).rejects.toThrow("embedding api down");
    expect(fail).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
  });
});

describe("screenRunFile for a talent pool entry", () => {
  const poolJob = () => job({ content: null, resumeId: "res-9" });
  const poolHandler = (row: Record<string, unknown> | null): RowHandler => (call, index) =>
    call.text.includes("FROM resumes r JOIN candidates") ? (row ? [row] : []) : handler(call, index);

  beforeEach(() => {
    getJob.mockResolvedValue(poolJob());
  });

  it("judges the stored resume with no read, extraction or embedding, and marks the source", async () => {
    const { pool } = fakePool(poolHandler({ candidate_id: "cand-9", facts, indexed: true }));

    const outcome = await screenRunFile(pool, FILE);

    expect(outcome).toEqual({ status: "done", applicationId: "app-1" });
    expect(read).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
    expect(extract).not.toHaveBeenCalled();
    expect(vi.mocked(embedResume)).not.toHaveBeenCalled();
    expect(vi.mocked(embedJobRequirements)).not.toHaveBeenCalled();

    expect(vi.mocked(ensureApplication)).toHaveBeenCalledWith(
      pool,
      expect.objectContaining({ candidateId: "cand-9", resumeId: "res-9", runId: "run-1", source: "talent_pool" }),
    );
    expect(retrieve.mock.calls.every((c) => c[1].resumeId === "res-9")).toBe(true);
    const operations = invoke.mock.calls.map((c) => (c[0] as { ctx: { operation: string } }).ctx.operation);
    expect(operations.sort()).toEqual(["judge", "summary"]);
    expect(upsert).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ candidateId: "cand-9", resumeId: "res-9" }),
    );
  });

  it("fails the file when the applicant is gone or past retention", async () => {
    const { pool } = fakePool(poolHandler(null));
    expect(await screenRunFile(pool, FILE)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("no longer available"),
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("fails the file when the resume was never indexed (nothing to retrieve, and it must not embed)", async () => {
    const { pool } = fakePool(poolHandler({ candidate_id: "cand-9", facts, indexed: false }));
    expect(await screenRunFile(pool, FILE)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("not indexed"),
    });
    expect(vi.mocked(embedResume)).not.toHaveBeenCalled();
  });
});

describe("handleScreenJob", () => {
  const attempt =(retryCount: number) => ({ retryCount, retryLimit: 2 });

  it("rethrows while retries remain", async () => {
    const { pool } = fakePool(handler);
    getJob.mockRejectedValue(new Error("db down"));

    await expect(handleScreenJob(pool, { runFileId: FILE }, attempt(0))).rejects.toThrow("db down");
    await expect(handleScreenJob(pool, { runFileId: FILE }, attempt(1))).rejects.toThrow("db down");
    expect(fail).not.toHaveBeenCalled();
  });

  it("marks the file failed on the last attempt instead of throwing, so the run still finishes", async () => {
    const { pool } = fakePool(handler);
    getJob.mockRejectedValue(new Error("db down"));

    await expect(handleScreenJob(pool, { runFileId: FILE }, attempt(2))).resolves.toBeUndefined();
    expect(fail).toHaveBeenCalledWith(pool, FILE, "db down");
  });

  it("rejects a malformed payload", async () => {
    const { pool } = fakePool(handler);
    await expect(handleScreenJob(pool, { runFileId: "nope" }, attempt(0))).rejects.toThrow();
  });
});
