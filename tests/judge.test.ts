import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeStructured } = vi.hoisted(() => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/llm/structured", () => ({ invokeStructured }));

import type { RetrievedChunk } from "@/lib/rag/retrieve";
import {
  buildJudgeSystemPrompt,
  JUDGE_MAX_TOKENS,
  judgeRequirement,
  judgeRequirements,
  judgeYoe,
  sanitizeJudgement,
  truncateWords,
} from "@/lib/screening/judge";

const chunks: RetrievedChunk[] = [
  { id: 11, section: "experience", ordinal: 1, content: "Built React apps for 4 years.", tag: "exp-1" },
  { id: 12, section: "skills", ordinal: 2, content: "React, TypeScript", tag: "skills" },
];
const requirement = { id: "req-1", label: "React experience", kind: "must", minValue: null };
const selection = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;

beforeEach(() => {
  vi.resetAllMocks();
});

describe("sanitizeJudgement", () => {
  const ids = [11, 12];

  it("keeps valid ids and the rating", () => {
    expect(
      sanitizeJudgement({ rating: 4, confidence: 0.8, chunkIds: [11, 12], rationale: "Built React apps." }, ids),
    ).toEqual({ rating: 4, confidence: 0.8, evidenceChunkIds: [11, 12], rationale: "Built React apps." });
  });

  it("drops chunk ids that were not retrieved", () => {
    const out = sanitizeJudgement({ rating: 5, confidence: 1, chunkIds: [11, 999, 12, 13], rationale: "x" }, ids);
    expect(out.evidenceChunkIds).toEqual([11, 12]);
  });

  it("falls back to rating 1 when no cited id survives", () => {
    const out = sanitizeJudgement({ rating: 5, confidence: 0.9, chunkIds: [999], rationale: "x" }, ids);
    expect(out.rating).toBe(1);
    expect(out.evidenceChunkIds).toEqual([]);
  });

  it("falls back to rating 1 when the model cites nothing", () => {
    expect(sanitizeJudgement({ rating: 3, confidence: 0.5, chunkIds: [], rationale: "x" }, ids).rating).toBe(1);
  });

  it("deduplicates ids and ignores non-integers", () => {
    const out = sanitizeJudgement({ rating: 3, confidence: 0.5, chunkIds: [11, 11, 11.5], rationale: "x" }, ids);
    expect(out.evidenceChunkIds).toEqual([11]);
  });

  it("clamps rating to 1-5 (rounded) and confidence to 0-1, and survives NaN", () => {
    expect(sanitizeJudgement({ rating: 9, confidence: 3, chunkIds: [11], rationale: "x" }, ids)).toMatchObject({
      rating: 5,
      confidence: 1,
    });
    expect(sanitizeJudgement({ rating: 3.6, confidence: -1, chunkIds: [11], rationale: "x" }, ids)).toMatchObject({
      rating: 4,
      confidence: 0,
    });
    expect(
      sanitizeJudgement({ rating: Number.NaN, confidence: Number.NaN, chunkIds: [11], rationale: "x" }, ids),
    ).toMatchObject({ rating: 1, confidence: 0 });
  });

  it("truncates the rationale to 30 words", () => {
    const long = Array.from({ length: 45 }, (_, i) => `w${i}`).join(" ");
    const out = sanitizeJudgement({ rating: 3, confidence: 0.5, chunkIds: [11], rationale: long }, ids);
    expect(out.rationale.split(" ")).toHaveLength(30);
    expect(truncateWords("a b c", 30)).toBe("a b c");
  });
});

describe("judgeYoe (no LLM)", () => {
  it.each([
    [5, 5, 5],
    [7, 5, 5],
    [4, 5, 4],
    [3, 5, 3],
    [1.5, 5, 2],
    [0.5, 5, 1],
    [0, 5, 1],
  ])("%s years against a %s-year minimum rates %s", (years, min, rating) => {
    expect(judgeYoe(years, min).rating).toBe(rating);
  });

  it("rates unknown years a neutral 3 with confidence 0, and cites no chunks", () => {
    expect(judgeYoe(null, 5)).toMatchObject({ rating: 3, confidence: 0, evidenceChunkIds: [] });
    expect(judgeYoe(4, null)).toMatchObject({ rating: 3, confidence: 0 });
  });

  it("never calls the model", () => {
    judgeYoe(4, 5);
    expect(invokeStructured).not.toHaveBeenCalled();
  });
});

describe("judgeRequirement", () => {
  it("skips the model and rates 1 when nothing was retrieved", async () => {
    const out = await judgeRequirement({ requirement, chunks: [], selection });
    expect(out).toMatchObject({ rating: 1, evidenceChunkIds: [] });
    expect(invokeStructured).not.toHaveBeenCalled();
  });

  it("makes one judge call with the chunk ids in the prompt and the run context", async () => {
    invokeStructured.mockResolvedValue({
      data: { rating: 4, confidence: 0.9, chunkIds: [11, 4242], rationale: "Four years of React." },
      usage: null,
    });

    const out = await judgeRequirement({ requirement, chunks, selection, runId: "run-1", applicationId: "app-1" });

    expect(invokeStructured).toHaveBeenCalledTimes(1);
    const call = invokeStructured.mock.calls[0][0] as {
      system: string;
      user: string;
      ctx: Record<string, unknown>;
    };
    expect(call.ctx).toMatchObject({ operation: "judge", selection, runId: "run-1", applicationId: "app-1" });
    expect(call.user).toContain("[chunk 11 | exp-1 | experience]");
    expect(call.user).toContain("React experience");
    expect(out.evidenceChunkIds).toEqual([11]);
    expect(out.rating).toBe(4);
  });

  it("leaves the system prompt untouched without anchors, and appends them after the rules with them", async () => {
    invokeStructured.mockResolvedValue({
      data: { rating: 4, confidence: 0.8, chunkIds: [11], rationale: "ok" },
      usage: null,
    });

    await judgeRequirement({ requirement, chunks, selection });
    await judgeRequirement({
      requirement,
      chunks,
      selection,
      anchors: [{ label: "React", rating: 4, evidence: ["Built React apps."] }],
    });

    const plain = (invokeStructured.mock.calls[0][0] as { system: string }).system;
    const anchored = (invokeStructured.mock.calls[1][0] as { system: string }).system;
    expect(plain).toBe(buildJudgeSystemPrompt());
    expect(anchored.startsWith(buildJudgeSystemPrompt())).toBe(true);
    expect(anchored).toContain("Calibration examples");
    expect(anchored).toContain('Evidence: "Built React apps."');
    // The anchors never reach the user message that carries the chunks being judged.
    expect((invokeStructured.mock.calls[1][0] as { user: string }).user).not.toContain("Calibration");
  });

  it("propagates model errors so the caller can fail the file", async () => {
    invokeStructured.mockRejectedValue(new Error("boom"));
    await expect(judgeRequirement({ requirement, chunks, selection })).rejects.toThrow("boom");
  });
});

describe("judgeRequirements (batched)", () => {
  const otherChunks: RetrievedChunk[] = [
    { id: 21, section: "experience", ordinal: 2, content: "Ran AWS deployments.", tag: "exp-2" },
  ];
  const aws = { id: "req-2", label: "AWS", kind: "nice", minValue: null };
  const items = [
    { requirement, chunks },
    { requirement: aws, chunks: otherChunks },
  ];
  const row = (n: number, over: Record<string, unknown> = {}) => ({
    requirement: n,
    rating: 4,
    confidence: 0.8,
    chunkIds: n === 1 ? [11] : [21],
    rationale: `r${n}`,
    ...over,
  });

  it("rates several requirements in ONE call, each against its own chunks only", async () => {
    invokeStructured.mockResolvedValue({
      data: { judgements: [row(1, { chunkIds: [11, 21] }), row(2)] },
      usage: null,
    });

    const out = await judgeRequirements({ items, selection, runId: "run-1", applicationId: "app-1" });

    expect(invokeStructured).toHaveBeenCalledTimes(1);
    const call = invokeStructured.mock.calls[0][0] as { user: string; ctx: Record<string, unknown> };
    expect(call.user).toContain("Requirement 1 (must): React experience");
    expect(call.user).toContain("Requirement 2 (nice): AWS");
    expect(call.ctx).toMatchObject({ operation: "judge", runId: "run-1", applicationId: "app-1" });
    // chunk 21 belongs to requirement 2: citing it under requirement 1 is dropped.
    expect(out[0]).toMatchObject({ rating: 4, evidenceChunkIds: [11] });
    expect(out[1]).toMatchObject({ rating: 4, evidenceChunkIds: [21] });
  });

  it("judges a requirement the model skipped or misnumbered on its own", async () => {
    invokeStructured
      .mockResolvedValueOnce({ data: { judgements: [row(1), row(7)] }, usage: null })
      .mockResolvedValueOnce({
        data: { rating: 3, confidence: 0.6, chunkIds: [21], rationale: "alone" },
        usage: null,
      });

    const out = await judgeRequirements({ items, selection });

    expect(invokeStructured).toHaveBeenCalledTimes(2);
    expect(out[1]).toMatchObject({ rating: 3, rationale: "alone" });
  });

  it("falls back to single calls when the answer has no judgements at all", async () => {
    invokeStructured.mockResolvedValueOnce({ data: {}, usage: null }).mockResolvedValue({
      data: { rating: 2, confidence: 0.5, chunkIds: [11], rationale: "weak" },
      usage: null,
    });

    const out = await judgeRequirements({ items, selection });

    expect(invokeStructured).toHaveBeenCalledTimes(3);
    expect(out.map((j) => j.rating)).toEqual([2, 1]);
  });

  it("does not send requirements without evidence, and skips the batch for one or none", async () => {
    invokeStructured.mockResolvedValue({
      data: { rating: 5, confidence: 0.9, chunkIds: [11], rationale: "solid" },
      usage: null,
    });

    const out = await judgeRequirements({ items: [items[0], { requirement: aws, chunks: [] }], selection });
    expect(invokeStructured).toHaveBeenCalledTimes(1);
    expect(out[0].rating).toBe(5);
    expect(out[1]).toMatchObject({ rating: 1, evidenceChunkIds: [] });

    invokeStructured.mockClear();
    expect(await judgeRequirements({ items: [{ requirement: aws, chunks: [] }], selection })).toHaveLength(1);
    expect(invokeStructured).not.toHaveBeenCalled();
  });

  it("sizes the answer budget to the batch", async () => {
    invokeStructured.mockResolvedValue({ data: { judgements: [row(1), row(2)] }, usage: null });
    await judgeRequirements({ items, selection });
    const budget = (invokeStructured.mock.calls[0][0] as { ctx: { maxTokens: number } }).ctx.maxTokens;
    expect(budget).toBe(200 + 2 * 130);

    invokeStructured.mockClear();
    invokeStructured.mockResolvedValue({
      data: { judgements: Array.from({ length: 8 }, (_, i) => row(i + 1)) },
      usage: null,
    });
    const eight = Array.from({ length: 8 }, () => items[0]);
    await judgeRequirements({ items: eight, selection });
    expect(
      (invokeStructured.mock.calls[0][0] as { ctx: { maxTokens: number } }).ctx.maxTokens,
    ).toBeGreaterThan(JUDGE_MAX_TOKENS);
  });
});

describe("judge prompt", () => {
  it("states the evidence-only rules and the RA 10911 ban, with no age criterion", () => {
    const system = buildJudgeSystemPrompt();
    expect(system).toContain("ONLY evidence");
    expect(system).toMatch(/rationale is at most 30 words/);
    expect(system).toContain("RA 10911");
    expect(system).toMatch(/civil status/);
    expect(system).toMatch(/religion/);
    expect(system).not.toMatch(/minAge|maxAge|Age range/i);
  });
});
