import { describe, expect, it } from "vitest";
import { hrCriteriaWire } from "@/lib/schemas/criteria";
import { groundedQuestionsWire } from "@/lib/schemas/interviewQuestions";
import {
  normalizeResumeBody,
  resumeBodyWire,
  resumeScreeningWire,
  toResumeScreening,
  type ResumeBodyWire,
} from "@/lib/schemas/resume";
import { usageQuerySchema } from "@/lib/schemas/usageQuery";

const wire = (over: Partial<ResumeBodyWire> = {}): ResumeBodyWire => ({
  candidateName: "Juan Dela Cruz",
  contactInfo: { email: "", phone: "", location: "" },
  summary: "",
  skills: [],
  skillsSections: [],
  standaloneProjects: [],
  experience: [],
  education: [],
  certificates: [],
  trainings: [],
  ...over,
});

const job = (over: Partial<ResumeBodyWire["experience"][number]> = {}) => ({
  title: "Dev",
  company: "Acme",
  duration: "2020 - 2021",
  location: "",
  jobResponsibilities: [],
  jobResponsibilityBlocks: [],
  specialistLead: "",
  projectsInclude: [],
  ...over,
});

describe("resumeBodyWire", () => {
  it("accepts a complete body and rejects one missing a required key", () => {
    expect(resumeBodyWire.safeParse(wire()).success).toBe(true);
    const { trainings: _omitted, ...incomplete } = wire();
    void _omitted;
    expect(resumeBodyWire.safeParse(incomplete).success).toBe(false);
  });
});

describe("normalizeResumeBody", () => {
  it("trims flat skills, drops placeholder-only lines and keeps wording verbatim", () => {
    const out = normalizeResumeBody(wire({ skills: ["  React  ", "—", "·", "", "• Node.js"] }));
    expect(out.skills).toEqual(["React", "• Node.js"]);
    expect(out.skillsSections).toBeUndefined();
  });

  it("makes flat skills the concatenation of sections and drops empty ones", () => {
    const out = normalizeResumeBody(
      wire({
        skills: ["ignored"],
        skillsSections: [
          { title: " FUNCTIONAL SKILLS ", items: ["Planning", "—"] },
          { title: "TECHNICAL SKILLS", items: ["SAP", "Ariba"] },
          { title: "EMPTY", items: ["—", ""] },
          { title: "  ", items: ["orphan"] },
        ],
      }),
    );
    expect(out.skillsSections).toEqual([
      { title: "FUNCTIONAL SKILLS", items: ["Planning"] },
      { title: "TECHNICAL SKILLS", items: ["SAP", "Ariba"] },
    ]);
    expect(out.skills).toEqual(["Planning", "SAP", "Ariba"]);
  });

  it("flattens responsibility blocks into jobResponsibilities and keeps the blocks", () => {
    const out = normalizeResumeBody(
      wire({
        experience: [
          job({
            jobResponsibilities: ["duplicate that must be ignored"],
            jobResponsibilityBlocks: [
              { subtitle: " Safety ", items: [" Audit sites ", ""] },
              { subtitle: "Empty", items: [] },
              { subtitle: "", items: ["Report"] },
            ],
          }),
        ],
      }),
    );
    expect(out.experience[0].jobResponsibilityBlocks).toEqual([
      { subtitle: "Safety", items: ["Audit sites"] },
      { subtitle: "", items: ["Report"] },
    ]);
    expect(out.experience[0].jobResponsibilities).toEqual(["Audit sites", "Report"]);
  });

  it("uses flat responsibilities when there are no blocks", () => {
    const out = normalizeResumeBody(
      wire({
        experience: [job({ jobResponsibilities: [" Built APIs ", ""], projectsInclude: [" Portal "] })],
      }),
    );
    expect(out.experience[0].jobResponsibilities).toEqual(["Built APIs"]);
    expect(out.experience[0].jobResponsibilityBlocks).toBeUndefined();
    expect(out.experience[0].projectsInclude).toEqual(["Portal"]);
  });

  it("turns empty location and specialistLead (and the legacy sentinel) into undefined", () => {
    const out = normalizeResumeBody(
      wire({
        experience: [
          job({ location: "  ", specialistLead: "NO_RESPONSIBILITIES_FOUND" }),
          job({ location: "Manila", specialistLead: " Lead text " }),
        ],
      }),
    );
    expect(out.experience[0].location).toBeUndefined();
    expect(out.experience[0].specialistLead).toBeUndefined();
    expect(out.experience[1].location).toBe("Manila");
    expect(out.experience[1].specialistLead).toBe("Lead text");
  });

  it("normalizes certificates: drops unnamed ones and empty dated groups", () => {
    const out = normalizeResumeBody(
      wire({
        certificates: [
          {
            name: " SAP CERTIFIED ASSOCIATE ",
            datedItems: [
              { period: " August 2024 ", items: [" Module A ", ""] },
              { period: "", items: [] },
            ],
          },
          { name: "AWS", datedItems: [] },
          { name: "  ", datedItems: [] },
        ],
      }),
    );
    expect(out.certificates).toEqual([
      {
        name: "SAP CERTIFIED ASSOCIATE",
        datedItems: [{ period: "August 2024", items: ["Module A"] }],
      },
      { name: "AWS" },
    ]);
  });

  it("returns undefined standaloneProjects when empty and cleans real ones", () => {
    expect(normalizeResumeBody(wire()).standaloneProjects).toBeUndefined();
    const out = normalizeResumeBody(
      wire({
        standaloneProjects: [
          { title: " Portal ", duration: "", companyOrContext: " Acme ", bullets: [" Shipped ", ""] },
          { title: " ", duration: "", companyOrContext: "", bullets: ["x"] },
        ],
      }),
    );
    expect(out.standaloneProjects).toEqual([
      { title: "Portal", duration: undefined, companyOrContext: "Acme", bullets: ["Shipped"] },
    ]);
  });

  it("keeps identity fields exactly as transcribed", () => {
    const out = normalizeResumeBody(
      wire({
        candidateName: "SHERMAINE NARIO TOREJA",
        contactInfo: { email: "a@b.co", phone: "123", location: "Cebu" },
        trainings: ["Safety 101"],
      }),
    );
    expect(out.candidateName).toBe("SHERMAINE NARIO TOREJA");
    expect(out.contactInfo).toEqual({ email: "a@b.co", phone: "123", location: "Cebu" });
    expect(out.trainings).toEqual(["Safety 101"]);
  });
});

describe("resumeScreeningWire", () => {
  const valid = {
    criteriaRatings: [{ criterion: "Must-have: React", rating: 4, evidence: "5 yrs" }],
    goodThings: ["g"],
    badThings: ["b"],
    assessment: { strengths: "s", concerns: "c", fitScore: 7, justification: "j" },
    recommendation: "Strong Candidate",
  };

  it("accepts valid output and maps it to ResumeScreening", () => {
    const parsed = resumeScreeningWire.parse(valid);
    expect(toResumeScreening(parsed)).toEqual(valid);
  });

  it.each([
    ["rating above 5", { criteriaRatings: [{ criterion: "c", rating: 6, evidence: "e" }] }],
    ["non-integer rating", { criteriaRatings: [{ criterion: "c", rating: 3.5, evidence: "e" }] }],
    ["fitScore above 10", { assessment: { ...valid.assessment, fitScore: 11 } }],
    ["fitScore below 1", { assessment: { ...valid.assessment, fitScore: 0 } }],
    ["fractional fitScore", { assessment: { ...valid.assessment, fitScore: 5.5 } }],
    ["unknown recommendation", { recommendation: "Maybe" }],
  ])("rejects %s", (_name, override) => {
    expect(resumeScreeningWire.safeParse({ ...valid, ...override }).success).toBe(false);
  });
});

describe("hrCriteriaWire", () => {
  const criteria = {
    mustHaveSkills: ["React"],
    niceToHaveSkills: [],
    softSkills: [],
    personalityTraits: [],
    achievements: [],
    schools: [],
    minYearsExperience: 3,
    maxGapMonthsAfterCompany: null,
    maxGapMonthsAfterGraduation: null,
    maxCompanies: null,
    notes: "",
  };

  it("drops model-returned age fields (RA 10911)", () => {
    const parsed = hrCriteriaWire.parse({ ...criteria, minAge: 25, maxAge: 35 });
    expect(parsed).toEqual(criteria);
    expect(parsed).not.toHaveProperty("minAge");
    expect(parsed).not.toHaveProperty("maxAge");
  });

  it("requires every field", () => {
    const { notes: _omitted, ...incomplete } = criteria;
    void _omitted;
    expect(hrCriteriaWire.safeParse(incomplete).success).toBe(false);
  });
});

describe("groundedQuestionsWire", () => {
  it("accepts questions that name a requirement and rejects a missing field", () => {
    expect(
      groundedQuestionsWire.safeParse({
        questions: [{ requirementRef: "R1", topic: "t", question: "q", why: "w" }],
      }).success,
    ).toBe(true);
    expect(
      groundedQuestionsWire.safeParse({ questions: [{ topic: "t", question: "q", why: "w" }] }).success,
    ).toBe(false);
  });
});

describe("usageQuerySchema", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";

  it("accepts a uuid and ISO dates or timestamps", () => {
    expect(
      usageQuerySchema.safeParse({ runId: uuid, from: "2026-11-01", to: "2026-11-30T10:00:00Z" }).success,
    ).toBe(true);
    expect(usageQuerySchema.safeParse({}).success).toBe(true);
  });

  it.each([
    { runId: "not-a-uuid" },
    { from: "yesterday" },
    { to: "2026-13-45" },
  ])("rejects %j", (bad) => {
    expect(usageQuerySchema.safeParse(bad).success).toBe(false);
  });
});
