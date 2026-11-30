import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeStructured } = vi.hoisted(() => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/llm/structured", () => ({ invokeStructured }));
vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/settings/settings", () => ({ loadEffectiveEnv: vi.fn(async () => process.env) }));
vi.mock("@/lib/records/applicationDetail", () => ({ getApplicationDetail: vi.fn() }));

import { GET, POST } from "@/app/api/applications/[id]/interview-questions/route";
import { getPool } from "@/lib/db";
import { StructuredOutputError } from "@/lib/llm/errors";
import { getApplicationDetail } from "@/lib/records/applicationDetail";
import { listInterviewQuestions, replaceInterviewQuestions } from "@/lib/records/interviewQuestions";
import type { CriterionView } from "@/lib/screening/criterionViews";
import {
  buildQuestionsSystemPrompt,
  buildQuestionsUserPrompt,
  FALLBACK_CRITERIA,
  generateGroundedQuestions,
  isWeakCriterion,
  mapGroundedQuestions,
  MAX_CRITERIA,
  MAX_QUESTIONS,
  pickQuestionCriteria,
} from "@/lib/screening/questions";
import { fakeDb, fakePool, type RowHandler } from "./helpers/fakeDb";

const APP = "44444444-4444-4444-8444-444444444444";
const SELECTION = { provider: "anthropic", model: "claude-sonnet-5-5" } as const;

const view = (id: string, over: Partial<CriterionView> = {}): CriterionView => ({
  requirementId: id,
  label: `Label ${id}`,
  kind: "must",
  weight: 3,
  rating: 5,
  confidence: 0.9,
  rationale: "Some rationale.",
  chunks: [],
  computed: false,
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("isWeakCriterion / pickQuestionCriteria", () => {
  it("is weak at rating <= 3 or confidence < 0.6, not at the boundary above, and not when confidence is unknown", () => {
    expect(isWeakCriterion({ rating: 3, confidence: 0.9 })).toBe(true);
    expect(isWeakCriterion({ rating: 4, confidence: 0.59 })).toBe(true);
    expect(isWeakCriterion({ rating: 4, confidence: 0.6 })).toBe(false);
    expect(isWeakCriterion({ rating: 5, confidence: null })).toBe(false);
  });

  it("takes only the weak or uncertain criteria, weakest first", () => {
    const picked = pickQuestionCriteria([
      view("strong"),
      view("mid", { rating: 3 }),
      view("low-conf", { rating: 5, confidence: 0.2 }),
      view("weak", { rating: 1, confidence: 0.9, weight: 1 }),
      view("weak-heavy", { rating: 1, confidence: 0.9, weight: 5 }),
    ]);

    expect(picked.fallback).toBe(false);
    // rating asc, then confidence asc, then weight desc.
    expect(picked.criteria.map((c) => c.requirementId)).toEqual(["weak-heavy", "weak", "mid", "low-conf"]);
  });

  it("caps the set at 10", () => {
    const many = Array.from({ length: 14 }, (_, i) => view(`r${i}`, { rating: 2 }));
    expect(pickQuestionCriteria(many).criteria).toHaveLength(MAX_CRITERIA);
  });

  it("falls back to the heaviest requirements when nothing is weak", () => {
    const picked = pickQuestionCriteria([
      view("a", { weight: 2 }),
      view("b", { weight: 5 }),
      view("c", { weight: 4 }),
      view("d", { weight: 5 }),
      view("e", { weight: 1 }),
    ]);
    expect(picked.fallback).toBe(true);
    expect(picked.criteria.map((c) => c.requirementId)).toEqual(["b", "d", "c"]);
    expect(picked.criteria).toHaveLength(FALLBACK_CRITERIA);
  });

  it("returns an empty pick for no criteria", () => {
    expect(pickQuestionCriteria([])).toEqual({ criteria: [], fallback: true });
  });
});

describe("prompts", () => {
  it("forbids protected topics and ties every question to a tag", () => {
    const system = buildQuestionsSystemPrompt();
    expect(system).toContain("RA 10911");
    ["age", "sex or gender", "marital status", "family", "religion", "health or disability", "nationality"].forEach((term) => {
      expect(system.toLowerCase()).toContain(term);
    });
    expect(system).toContain("requirementRef");
    expect(system).toMatch(/6-10 questions/);
  });

  it("tags each criterion R1.. with rating, confidence, rationale and the cited text, never a database id", () => {
    const user = buildQuestionsUserPrompt(
      [
        view("11111111-1111-4111-8111-111111111111", {
          label: "React",
          rating: 2,
          confidence: 0.4,
          rationale: "Only a side project.",
          chunks: [{ id: 1, tag: "#proj-1", text: "Built a React dashboard.\n\nShipped it." }],
        }),
        view("22222222-2222-4222-8222-222222222222", { label: "AWS", confidence: null }),
      ],
      { jobTitle: "Frontend engineer" },
    );

    expect(user).toContain("Job: Frontend engineer");
    expect(user).toContain("[R1] (must) React");
    expect(user).toContain("Rating 2/5, confidence 0.40. Rationale: Only a side project.");
    expect(user).toContain('- #proj-1: "Built a React dashboard. Shipped it."');
    expect(user).toContain("[R2] (must) AWS");
    expect(user).toContain("confidence unknown");
    expect(user).toContain("Resume text: none cited.");
    expect(user).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  });

  it("says so when it is a fallback set", () => {
    expect(buildQuestionsUserPrompt([view("a")], { fallback: true })).toContain("No requirement was rated weak");
  });
});

describe("mapGroundedQuestions", () => {
  const criteria = [view("req-1", { label: "React" }), view("req-2", { label: "AWS" })];
  const q = (requirementRef: string, question: string, topic = "T", why = "W") => ({
    requirementRef,
    topic,
    question,
    why,
  });

  it("links each question to its requirement and drops tags that were not given", () => {
    const out = mapGroundedQuestions(
      { questions: [q("R1", "Tell me about React."), q("R9", "Invented tag?"), q("r2", "Describe your AWS setup.")] },
      criteria,
    );
    expect(out).toEqual([
      { requirementId: "req-1", topic: "T", question: "Tell me about React.", why: "W" },
      { requirementId: "req-2", topic: "T", question: "Describe your AWS setup.", why: "W" },
    ]);
  });

  it("accepts a tag written as [R1] or ' R 2 ', drops empty and duplicate questions, and fills a blank topic or why", () => {
    const out = mapGroundedQuestions(
      {
        questions: [q("[R1]", "First?", "", ""), q(" R 2 ", "Second?"), q("R1", "first?"), q("R1", "   ")],
      },
      criteria,
    );
    expect(out.map((o) => o.question)).toEqual(["First?", "Second?"]);
    expect(out[0]).toMatchObject({ topic: "React", why: 'Probes "React".' });
  });

  it("keeps at most 10 questions", () => {
    const wire = { questions: Array.from({ length: 15 }, (_, i) => q("R1", `Question ${i}?`)) };
    expect(mapGroundedQuestions(wire, criteria)).toHaveLength(MAX_QUESTIONS);
  });
});

describe("generateGroundedQuestions", () => {
  it("makes one structured 'questions' call for the application and returns linked questions", async () => {
    invokeStructured.mockResolvedValue({
      data: {
        questions: [{ requirementRef: "R1", topic: "React", question: "Walk me through it.", why: "Weak evidence." }],
      },
      usage: null,
    });

    const out = await generateGroundedQuestions({
      criteria: [view("req-1")],
      jobTitle: "Dev",
      selection: SELECTION,
      applicationId: APP,
    });

    expect(out).toEqual([
      { requirementId: "req-1", topic: "React", question: "Walk me through it.", why: "Weak evidence." },
    ]);
    expect(invokeStructured).toHaveBeenCalledTimes(1);
    const call = invokeStructured.mock.calls[0][0] as { ctx: Record<string, unknown>; system: string };
    expect(call.ctx).toMatchObject({ operation: "questions", selection: SELECTION, applicationId: APP });
    expect(call.system).toBe(buildQuestionsSystemPrompt());
  });

  it("throws StructuredOutputError when no question names a given tag", async () => {
    invokeStructured.mockResolvedValue({
      data: { questions: [{ requirementRef: "R7", topic: "x", question: "q?", why: "w" }] },
      usage: null,
    });
    await expect(
      generateGroundedQuestions({ criteria: [view("req-1")], selection: SELECTION, applicationId: APP }),
    ).rejects.toBeInstanceOf(StructuredOutputError);
  });
});

describe("interview question records", () => {
  it("replaces the whole set: delete, then one insert with an ordinal per question", async () => {
    const { db, calls } = fakeDb();
    await replaceInterviewQuestions(db, APP, [
      { requirementId: "r1", topic: "A", question: "Q1?", why: "W1" },
      { requirementId: "r2", topic: "B", question: "Q2?", why: "W2" },
    ]);

    expect(calls[0].text).toContain("DELETE FROM interview_questions");
    expect(calls[0].values).toEqual([APP]);
    expect(calls[1].text).toContain("INSERT INTO interview_questions");
    expect(calls[1].values).toEqual([APP, "r1", 0, "A", "Q1?", "W1", "r2", 1, "B", "Q2?", "W2"]);
  });

  it("only deletes when the new set is empty", async () => {
    const { db, calls } = fakeDb();
    await replaceInterviewQuestions(db, APP, []);
    expect(calls).toHaveLength(1);
  });

  it("lists questions in order with the linked requirement label (null once it was deleted)", async () => {
    const { db, calls } = fakeDb(() => [
      { id: "q1", requirement_id: "r1", label: "React", topic: "A", question: "Q1?", why: "W1" },
      { id: "q2", requirement_id: null, label: null, topic: "B", question: "Q2?", why: "W2" },
    ]);
    const out = await listInterviewQuestions(db, APP);
    expect(out).toEqual([
      { id: "q1", requirementId: "r1", requirementLabel: "React", topic: "A", question: "Q1?", why: "W1" },
      { id: "q2", requirementId: null, requirementLabel: null, topic: "B", question: "Q2?", why: "W2" },
    ]);
    expect(calls[0].text).toContain("ORDER BY q.ordinal");
  });
});

describe("/api/applications/:id/interview-questions", () => {
  const detail = (
    criteria: unknown[] = [
      { requirementId: "r1", rating: 2, confidence: 0.9, evidenceChunkIds: [11], rationale: "Weak." },
      { requirementId: "r2", rating: 5, confidence: 0.9, evidenceChunkIds: [], rationale: "Strong." },
    ],
  ) =>
    ({
      job: { id: "job-1", title: "Frontend engineer" },
      item: { criteria },
      requirements: [
        { id: "r1", ordinal: 1, label: "React", kind: "must", weight: 5, metCount: 0 },
        { id: "r2", ordinal: 2, label: "AWS", kind: "nice", weight: 2, metCount: 1 },
      ],
      chunks: [{ id: 11, section: "experience", ordinal: 1, content: "Built React apps.", tag: "#exp-1" }],
    }) as never;

  const stored: RowHandler = (call) =>
    call.text.includes("FROM interview_questions q")
      ? [{ id: "q1", requirement_id: "r1", label: "React", topic: "React", question: "Walk me through it.", why: "Weak." }]
      : [];

  const request = (body: unknown = {}) =>
    new Request("http://localhost/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const ctx = { params: { id: APP } };

  it("GET returns the stored questions and 400s a bad id", async () => {
    vi.mocked(getPool).mockReturnValue(fakePool(stored).pool);
    const res = await GET(new Request("http://localhost/x"), ctx);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { questions: unknown[] }).questions).toHaveLength(1);

    expect((await GET(new Request("http://localhost/x"), { params: { id: "nope" } })).status).toBe(400);
  });

  it("POST generates from the weak criteria only, stores the set in one transaction and returns it", async () => {
    const fake = fakePool(stored);
    vi.mocked(getPool).mockReturnValue(fake.pool);
    vi.mocked(getApplicationDetail).mockResolvedValue(detail());
    invokeStructured.mockResolvedValue({
      data: {
        questions: [{ requirementRef: "R1", topic: "React", question: "Walk me through it.", why: "Weak." }],
      },
      usage: null,
    });

    const res = await POST(request({ provider: "anthropic", model: "claude-sonnet-5-5" }), ctx);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { questions: Array<{ requirementLabel: string }> };
    expect(body.questions[0].requirementLabel).toBe("React");

    const call = invokeStructured.mock.calls[0][0] as { user: string; ctx: Record<string, unknown> };
    expect(call.user).toContain("[R1] (must) React");
    expect(call.user).toContain("Built React apps.");
    expect(call.user).not.toContain("AWS");
    expect(call.ctx).toMatchObject({ operation: "questions", applicationId: APP });

    const statements = fake.statements();
    expect(statements).toContain("BEGIN");
    expect(statements).toContain("DELETE FROM interview_questions");
    expect(statements).toContain("INSERT INTO interview_questions");
    expect(statements).toContain("COMMIT");
    const insert = fake.calls.find((c) => c.text.includes("INSERT INTO interview_questions"))!;
    // Linked to the requirement row, not just to text.
    expect(insert.values).toEqual([APP, "r1", 0, "React", "Walk me through it.", "Weak."]);
  });

  it("POST 404s an unknown or unscored application and 409s one with no criterion scores", async () => {
    vi.mocked(getPool).mockReturnValue(fakePool(stored).pool);

    vi.mocked(getApplicationDetail).mockResolvedValue(null);
    expect((await POST(request(), ctx)).status).toBe(404);

    vi.mocked(getApplicationDetail).mockResolvedValue(detail([]));
    expect((await POST(request(), ctx)).status).toBe(409);
    expect(invokeStructured).not.toHaveBeenCalled();
  });

  it("POST keeps the old set when the model returns nothing usable (502, nothing deleted)", async () => {
    const fake = fakePool(stored);
    vi.mocked(getPool).mockReturnValue(fake.pool);
    vi.mocked(getApplicationDetail).mockResolvedValue(detail());
    invokeStructured.mockResolvedValue({ data: { questions: [] }, usage: null });

    const res = await POST(request(), ctx);

    expect(res.status).toBe(502);
    expect(fake.calls.some((c) => c.text.includes("DELETE FROM interview_questions"))).toBe(false);
  });

  it("POST 400s a model outside the allowlist before any model call", async () => {
    vi.mocked(getPool).mockReturnValue(fakePool(stored).pool);
    vi.mocked(getApplicationDetail).mockResolvedValue(detail());
    const res = await POST(request({ provider: "openai", model: "gpt-9" }), ctx);
    expect(res.status).toBe(400);
    expect(invokeStructured).not.toHaveBeenCalled();
  });
});
