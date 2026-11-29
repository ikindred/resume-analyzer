import { beforeEach, describe, expect, it, vi } from "vitest";

const { create } = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create } };
  },
}));

import { POST as extractCriteria } from "@/app/api/extract-criteria/route";
import { analyzeResume } from "@/lib/analyzeResume";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";

/** Age appears in prompts only as a prohibition, never as a field or rule to apply. */
const AGE_CRITERIA = /minAge|maxAge|Age not stated|Age range/i;

const reply = (payload: unknown) => ({
  choices: [{ message: { content: JSON.stringify(payload) } }],
});

type Call = { messages: Array<{ role: string; content: string }> };
const callAt = (i: number): Call => create.mock.calls[i][0] as Call;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("OPENAI_API_KEY", "test-key");
});

describe("extract-criteria prompt", () => {
  it("has no age fields, forbids protected traits, and drops model-returned age", async () => {
    create.mockResolvedValue(
      reply({ mustHaveSkills: ["React"], minAge: 25, maxAge: 35, notes: "" }),
    );

    const res = await extractCriteria(
      new Request("http://localhost/api/extract-criteria", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobDescription: "Frontend engineer, React." }),
      }),
    );

    const system = callAt(0).messages[0].content;
    expect(system).not.toMatch(AGE_CRITERIA);
    expect(system).toContain("RA 10911");
    expect(system).toMatch(/civil status/);
    expect(system).toMatch(/religion/);

    const body = await res.json();
    expect(body.mustHaveSkills).toEqual(["React"]);
    expect(body).not.toHaveProperty("minAge");
    expect(body).not.toHaveProperty("maxAge");
  });
});

describe("screening prompt", () => {
  const extractionJson = {
    candidateName: "Juan Dela Cruz",
    contactInfo: { email: "", phone: "", location: "" },
    summary: "",
    skills: [],
    experience: [],
    education: [],
    certificates: [],
    trainings: [],
  };
  const screeningJson = {
    criteriaRatings: [],
    goodThings: [],
    badThings: [],
    assessment: { strengths: "s", concerns: "c", fitScore: 5, justification: "j" },
    recommendation: "Consider for Interview",
  };

  it("forbids protected traits and never sends legacy age criteria", async () => {
    create
      .mockResolvedValueOnce(reply(extractionJson))
      .mockResolvedValueOnce(reply(screeningJson));

    const legacy = parseHrCriteriaJson(
      JSON.stringify({ mustHaveSkills: ["React"], minAge: 25, maxAge: 35 }),
    );
    await analyzeResume("Juan Dela Cruz resume text", legacy);

    const screening = callAt(1).messages;
    expect(screening[0].content).not.toMatch(AGE_CRITERIA);
    expect(screening[0].content).toContain("RA 10911");
    expect(screening[0].content).toMatch(/civil status/);
    expect(screening[1].content).not.toMatch(AGE_CRITERIA);
  });
});
