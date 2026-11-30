import { describe, expect, it } from "vitest";
import { recommendationFor, toResumeAnalysis, type PdfViewInput } from "@/lib/screening/pdfView";

const base: PdfViewInput = {
  item: {
    fullName: "Jane Doe",
    rankScore: 88,
    gated: false,
    summary: { strengths: ["Led React front end (#exp-1)"], concerns: ["No payments work"] },
    criteria: [
      { requirementId: "r1", rating: 5, confidence: 0.9, evidenceChunkIds: [11, 99], rationale: "Led the React front end." },
      { requirementId: "r2", rating: 9, confidence: null, evidenceChunkIds: [], rationale: null },
    ],
    body: { candidateName: "Jane A. Doe", summary: "Engineer", skills: ["React"] },
  },
  requirements: [
    { id: "r1", label: "React" },
    { id: "r2", label: "AWS" },
  ],
  chunks: [{ id: 11, section: "experience", ordinal: 1, content: "Led   the React\nfront end.", tag: "#exp-1 · Lead" }],
  contact: { email: "jane@example.com", phone: "0917", location: "Makati" },
};

describe("toResumeAnalysis", () => {
  it("maps criteria to labelled ratings with rationale and the cited quote", () => {
    const analysis = toResumeAnalysis(base);
    expect(analysis.criteriaRatings[0]).toEqual({
      criterion: "React",
      rating: 5,
      evidence: 'Led the React front end. | #exp-1 · Lead: "Led the React front end."',
    });
  });

  it("ignores cited ids that are not in the loaded chunks and clamps ratings", () => {
    const analysis = toResumeAnalysis(base);
    expect(analysis.criteriaRatings[0].evidence).not.toContain("99");
    expect(analysis.criteriaRatings[1]).toMatchObject({ criterion: "AWS", rating: 5, evidence: "" });
  });

  it("carries the narrative, contact and body fields", () => {
    const analysis = toResumeAnalysis(base);
    expect(analysis.candidateName).toBe("Jane A. Doe");
    expect(analysis.contactInfo).toEqual(base.contact);
    expect(analysis.goodThings).toEqual(["Led React front end (#exp-1)"]);
    expect(analysis.badThings).toEqual(["No payments work"]);
    expect(analysis.skills).toEqual(["React"]);
    expect(analysis.assessment.fitScore).toBe(9);
  });

  it("falls back to the candidate name and marks gated candidates", () => {
    const analysis = toResumeAnalysis({ ...base, item: { ...base.item, body: {}, gated: true } });
    expect(analysis.candidateName).toBe("Jane Doe");
    expect(analysis.recommendation).toBe("Not a Match");
    expect(analysis.assessment.justification).toMatch(/must-have/);
  });

  it("clips very long quotes", () => {
    const long = "word ".repeat(200);
    const analysis = toResumeAnalysis({
      ...base,
      chunks: [{ id: 11, section: "experience", ordinal: 1, content: long, tag: "#exp-1" }],
    });
    expect(analysis.criteriaRatings[0].evidence.length).toBeLessThan(300);
    expect(analysis.criteriaRatings[0].evidence).toContain("…");
  });
});

describe("recommendationFor", () => {
  it("is display only: gate, then 70 and 45", () => {
    expect(recommendationFor(95, true)).toBe("Not a Match");
    expect(recommendationFor(70, false)).toBe("Strong Candidate");
    expect(recommendationFor(45, false)).toBe("Consider for Interview");
    expect(recommendationFor(44.9, false)).toBe("Not a Match");
  });
});
