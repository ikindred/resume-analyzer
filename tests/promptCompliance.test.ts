import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeStructured } = vi.hoisted(() => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/llm/structured", () => ({ invokeStructured }));

import { POST as extractCriteria } from "@/app/api/extract-criteria/route";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { LlmConfigError, LlmSelectionError, StructuredOutputError } from "@/lib/llm/errors";
import { hrCriteriaWire } from "@/lib/schemas/criteria";
import { extractResumeBody } from "@/lib/screening/analyzeResumeText";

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

describe("extractResumeBody", () => {
  const extraction = {
    candidateName: "Juan Dela Cruz",
    contactInfo: { email: "juan@example.com", phone: "0917", location: "Manila" },
    summary: "", skills: [], skillsSections: [], standaloneProjects: [],
    experience: [], education: [], certificates: [], trainings: [],
  };

  beforeEach(() => {
    invokeStructured.mockResolvedValueOnce(ok(extraction));
  });

  it("transcribes on the chosen extraction provider/model and keeps contact info", async () => {
    const body = await extractResumeBody("Juan Dela Cruz\nSoftware engineer", {
      provider: "anthropic",
      model: "claude-haiku-5-5",
    });
    expect(callAt(0).ctx.operation).toBe("extract");
    expect(callAt(0).ctx.selection).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
    expect(body.contactInfo.email).toBe("juan@example.com");
  });

  it("rejects a model outside the allowlist before calling any provider", async () => {
    invokeStructured.mockReset();
    await expect(extractResumeBody("text", { model: "nope" })).rejects.toBeInstanceOf(LlmSelectionError);
    expect(invokeStructured).not.toHaveBeenCalled();
  });
});
