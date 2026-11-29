import { describe, expect, it } from "vitest";
import {
  recommendationFor,
  toRankedCandidate,
  type LegacyItem,
} from "@/lib/screening/legacyView";

const requirements = [
  { id: "r1", label: "React" },
  { id: "r2", label: "AWS" },
];

const item = (over: Partial<LegacyItem> = {}): LegacyItem => ({
  rank: 2,
  fileName: "jane.pdf",
  fullName: "Jane Dela Cruz",
  rankScore: 72.7,
  gated: false,
  candidateId: "cand-1",
  resumeId: "res-1",
  summary: { version: 2, strengths: ["Strong React [exp-1]"], concerns: ["No AWS"], gates: { failed: [], unknown: [] } },
  criteria: [
    { requirementId: "r1", rating: 5, rationale: "Four years of React." },
    { requirementId: "r2", rating: 1, rationale: null },
  ],
  body: { candidateName: "Jane D.", skills: ["React"], experience: [{ title: "Dev" }] },
  ...over,
});

describe("recommendationFor", () => {
  it.each([
    [90, false, "Strong Candidate"],
    [70, false, "Strong Candidate"],
    [69.9, false, "Consider for Interview"],
    [45, false, "Consider for Interview"],
    [44.9, false, "Not a Match"],
    [99, true, "Not a Match"],
  ])("score %s gated=%s -> %s", (score, gated, expected) => {
    expect(recommendationFor(score, gated)).toBe(expected);
  });
});

describe("toRankedCandidate", () => {
  it("maps ratings to criteria labels and the pipeline narrative to good/bad things", () => {
    const ranked = toRankedCandidate(item(), requirements);

    expect(ranked).toMatchObject({ rank: 2, fileName: "jane.pdf", rankScore: 72.7 });
    expect(ranked.analysis.criteriaRatings).toEqual([
      { criterion: "React", rating: 5, evidence: "Four years of React." },
      { criterion: "AWS", rating: 1, evidence: "" },
    ]);
    expect(ranked.analysis.goodThings).toEqual(["Strong React [exp-1]"]);
    expect(ranked.analysis.badThings).toEqual(["No AWS"]);
    expect(ranked.analysis.assessment).toMatchObject({ fitScore: 7, strengths: "Strong React [exp-1]" });
    expect(ranked.analysis.recommendation).toBe("Strong Candidate");
  });

  it("uses the stored body, falls back to the candidate name, and never carries contact details", () => {
    const ranked = toRankedCandidate(item({ body: {} }), requirements);
    expect(ranked.analysis.candidateName).toBe("Jane Dela Cruz");
    expect(ranked.analysis.skills).toEqual([]);
    expect(ranked.analysis.contactInfo).toEqual({ email: "", phone: "", location: "" });

    expect(toRankedCandidate(item(), requirements).analysis.skills).toEqual(["React"]);
  });

  it("reads a v1 (string) summary and clamps out-of-range numbers", () => {
    const ranked = toRankedCandidate(
      item({
        summary: { strengths: "Solid", concerns: "" },
        rankScore: 100,
        criteria: [{ requirementId: "zzz", rating: 9, rationale: "x" }],
      }),
      requirements,
    );
    expect(ranked.analysis.goodThings).toEqual(["Solid"]);
    expect(ranked.analysis.badThings).toEqual([]);
    expect(ranked.analysis.assessment.fitScore).toBe(10);
    expect(ranked.analysis.criteriaRatings[0]).toMatchObject({ criterion: "Requirement", rating: 5 });
  });

  it("labels a gated candidate Not a Match and links the stored record", () => {
    const ranked = toRankedCandidate(item({ gated: true, rankScore: 95 }), requirements);
    expect(ranked.analysis.recommendation).toBe("Not a Match");
    expect(ranked.analysis.assessment.justification).toContain("not met");
    expect(ranked.record).toEqual({ persisted: true, candidateId: "cand-1", resumeId: "res-1", deduped: false });
  });
});
