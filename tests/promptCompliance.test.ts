import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeStructured } = vi.hoisted(() => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/llm/structured", () => ({ invokeStructured }));

import { POST as extractCriteria } from "@/app/api/extract-criteria/route";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { LlmConfigError, LlmSelectionError, StructuredOutputError } from "@/lib/llm/errors";
import { hrCriteriaWire } from "@/lib/schemas/criteria";
import { analyzeResume } from "@/lib/screening/analyzeResumeText";

/** Age appears in prompts only as a prohibition, never as a field or rule to apply. */
const AGE_CRITERIA = /minAge|maxAge|Age not stated|Age range/i;

interface Call {
  system: string;
  user: string;
  ctx: { operation: string; selection: { provider: string; model: string } };
}
const callAt = (i: number): Call => invokeStructured.mock.calls[i][0] as Call;
const ok = (data: unknown) => ({ data, usage: null });

const criteria = {
  mustHaveSkills: ["React"],
  niceToHaveSkills: [],
  softSkills: [],
  personalityTraits: [],
  achievements: [],
  schools: [],
  minYearsExperience: null,
  maxGapMonthsAfterCompany: null,
  maxGapMonthsAfterGraduation: null,
  maxCompanies: null,
  notes: "",
};

const criteriaRequest = (body: object) =>
  new Request("http://localhost/api/extract-criteria", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("extract-criteria", () => {
  it("has no age fields, forbids protected traits, and returns the model's criteria", async () => {
    invokeStructured.mockResolvedValue(ok(criteria));

    const res = await extractCriteria(criteriaRequest({ jobDescription: "Frontend engineer, React." }));

    const { system, ctx } = callAt(0);
    expect(system).not.toMatch(AGE_CRITERIA);
    expect(system).toContain("RA 10911");
    expect(system).toMatch(/civil status/);
    expect(system).toMatch(/religion/);
    expect(ctx.operation).toBe("criteria");
    expect(await res.json()).toEqual(criteria);
  });

  it("drops model-returned age at the schema (RA 10911)", () => {
    const parsed = hrCriteriaWire.parse({ ...criteria, minAge: 25, maxAge: 35 });
    expect(parsed).not.toHaveProperty("minAge");
    expect(parsed).not.toHaveProperty("maxAge");
  });

  it("passes a requested provider/model through and 400s on one outside the allowlist", async () => {
    invokeStructured.mockResolvedValue(ok(criteria));
    await extractCriteria(
      criteriaRequest({ jobDescription: "x", provider: "anthropic", model: "claude-haiku-5-5" }),
    );
    expect(callAt(0).ctx.selection).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });

    invokeStructured.mockClear();
    const bad = await extractCriteria(criteriaRequest({ jobDescription: "x", model: "gpt-9" }));
    expect(bad.status).toBe(400);
    expect(invokeStructured).not.toHaveBeenCalled();
  });

  it("maps typed LLM errors to 502 and 500", async () => {
    invokeStructured.mockRejectedValueOnce(new StructuredOutputError("bad"));
    expect((await extractCriteria(criteriaRequest({ jobDescription: "x" }))).status).toBe(502);

    invokeStructured.mockRejectedValueOnce(new LlmConfigError("OPENAI_API_KEY is not configured"));
    const res = await extractCriteria(criteriaRequest({ jobDescription: "x" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("OPENAI_API_KEY");
  });
});

describe("analyzeResume prompts", () => {
  const extraction = {
    candidateName: "Juan Dela Cruz",
    contactInfo: { email: "juan@example.com", phone: "0917", location: "Manila" },
    summary: "",
    skills: [],
    skillsSections: [],
    standaloneProjects: [],
    experience: [],
    education: [],
    certificates: [],
    trainings: [],
  };
  const screening = {
    criteriaRatings: [],
    goodThings: [],
    badThings: [],
    assessment: { strengths: "s", concerns: "c", fitScore: 5, justification: "j" },
    recommendation: "Consider for Interview",
  };

  beforeEach(() => {
    invokeStructured.mockResolvedValueOnce(ok(extraction)).mockResolvedValueOnce(ok(screening));
  });

  it("forbids protected traits and never sends legacy age criteria", async () => {
    const legacy = parseHrCriteriaJson(
      JSON.stringify({ mustHaveSkills: ["React"], minAge: 25, maxAge: 35 }),
    );
    await analyzeResume("Juan Dela Cruz resume text", legacy);

    const screeningCall = callAt(1);
    expect(screeningCall.system).not.toMatch(AGE_CRITERIA);
    expect(screeningCall.system).toContain("RA 10911");
    expect(screeningCall.system).toMatch(/civil status/);
    expect(screeningCall.user).not.toMatch(AGE_CRITERIA);
  });

  it("runs extract then judge on the chosen provider/model", async () => {
    await analyzeResume("text", undefined, { provider: "anthropic", model: "claude-haiku-5-5" });

    expect(callAt(0).ctx.operation).toBe("extract");
    expect(callAt(1).ctx.operation).toBe("judge");
    for (const i of [0, 1]) {
      expect(callAt(i).ctx.selection).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
    }
  });

  it("merges extraction with screening and keeps contact info (routes redact for the client)", async () => {
    const analysis = await analyzeResume("Juan Dela Cruz\nSoftware engineer, 5 years");

    expect(analysis.candidateName).toBe("Juan Dela Cruz");
    expect(analysis.contactInfo).toEqual({
      email: "juan@example.com",
      phone: "0917",
      location: "Manila",
    });
    expect(analysis.recommendation).toBe("Consider for Interview");
    expect(analysis.assessment.fitScore).toBe(5);
  });

  it("rejects a model outside the allowlist before calling any provider", async () => {
    invokeStructured.mockReset();
    await expect(analyzeResume("text", undefined, { model: "nope" })).rejects.toBeInstanceOf(
      LlmSelectionError,
    );
    expect(invokeStructured).not.toHaveBeenCalled();
  });
});
