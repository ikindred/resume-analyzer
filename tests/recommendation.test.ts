import { describe, expect, it } from "vitest";
import { compareReport, isAiFit, recommend, type RecommendCriterion } from "@/lib/scoring/recommendation";

/** `total` must-haves, the first `missed` rated 1 (lacking), the rest 5. Plus two nice-to-haves. */
const musts = (total: number, missed: number): RecommendCriterion[] =>
  Array.from({ length: total }, (_, i) => ({
    label: `Must ${i + 1}`,
    kind: "must",
    rating: i < missed ? 1 : 5,
  }));

const nice: RecommendCriterion[] = [
  { label: "AWS", kind: "nice", rating: 1 },
  { label: "Docker", kind: "nice", rating: 5 },
];

describe("recommend", () => {
  it("highly recommended: a very strong score with at most one of 12 must-haves lacking", () => {
    expect(recommend({ score: 88, criteria: musts(12, 0) }).tier).toBe("highly_recommended");
    const minimal = recommend({ score: 84, criteria: musts(12, 1) });
    expect(minimal.tier).toBe("highly_recommended");
    expect(minimal.lacking.must).toEqual(["Must 1"]);
    expect(minimal.reason).toBe("Very strong, only 1 of 12 must-haves lacking");
  });

  it("for interview: some must-haves lacking (up to a quarter) are listed, not held against the candidate", () => {
    const result = recommend({ score: 70, criteria: [...musts(12, 3), ...nice] });
    expect(result.tier).toBe("for_interview");
    expect(result.lacking).toEqual({ must: ["Must 1", "Must 2", "Must 3"], nice: ["AWS"], facts: [] });
    expect(result.reason).toBe("Worth interviewing, lacking 3 of 12 must-haves");
  });

  it("for interview: a strong score that misses two of 12 is not 'highly' (too many missed)", () => {
    expect(recommend({ score: 90, criteria: musts(12, 2) }).tier).toBe("for_interview");
  });

  it("not for interview: a lot is missing (4 of 12 must-haves, like a resume with no Python, NoSQL, FastAPI, Flask)", () => {
    const result = recommend({ score: 60, criteria: musts(12, 4) });
    expect(result.tier).toBe("not_for_interview");
    expect(result.reason).toBe("Lacking 4 of 12 must-haves");
  });

  it("not for interview: a low score even with every must-have met", () => {
    const result = recommend({ score: 50, criteria: musts(8, 0) });
    expect(result.tier).toBe("not_for_interview");
    expect(result.reason).toBe("Low overall score (50)");
  });

  it("a small job tolerates one lacking must-have: 1 of 3 is still for interview", () => {
    expect(recommend({ score: 70, criteria: musts(3, 1) }).tier).toBe("for_interview");
    expect(recommend({ score: 70, criteria: musts(3, 2) }).tier).toBe("not_for_interview");
    // ...but never 'highly' when one of only 3 is missing.
    expect(recommend({ score: 95, criteria: musts(3, 1) }).tier).toBe("for_interview");
  });

  it("a failed facts gate (recruiter limit) is not for interview and says why", () => {
    const result = recommend({
      score: 90,
      criteria: musts(5, 0),
      factsFailed: ["5 companies, more than the allowed 3"],
    });
    expect(result.tier).toBe("not_for_interview");
    expect(result.lacking.facts).toEqual(["5 companies, more than the allowed 3"]);
    expect(result.reason).toContain("5 companies");
  });

  it("the AI fit can hold a candidate back but never raise one", () => {
    // weak fit vetoes an otherwise good score...
    expect(recommend({ score: 90, criteria: musts(8, 0), aiFit: "weak" }).tier).toBe("not_for_interview");
    // ...a moderate fit keeps 'highly' at 'for interview'...
    expect(recommend({ score: 90, criteria: musts(8, 0), aiFit: "moderate" }).tier).toBe("for_interview");
    // ...and a strong fit cannot rescue too many missing must-haves or a low score.
    expect(recommend({ score: 60, criteria: musts(12, 5), aiFit: "strong" }).tier).toBe("not_for_interview");
    expect(recommend({ score: 40, criteria: musts(8, 0), aiFit: "strong" }).tier).toBe("not_for_interview");
    // Older screenings have no verdict: the numbers decide alone.
    expect(recommend({ score: 90, criteria: musts(8, 0), aiFit: null }).tier).toBe("highly_recommended");
  });

  it("counts the experience requirement as a must-have and ignores soft skills", () => {
    const result = recommend({
      score: 75,
      criteria: [
        ...musts(4, 0),
        { label: "At least 2 years of experience", kind: "yoe", rating: 1 },
        { label: "Communication", kind: "soft", rating: 1 },
      ],
    });
    expect(result.mustTotal).toBe(5);
    expect(result.lacking.must).toEqual(["At least 2 years of experience"]);
    expect(result.lacking.nice).toEqual([]);
    expect(result.tier).toBe("for_interview");
  });

  it("a job with no must-haves is decided by the score alone", () => {
    expect(recommend({ score: 85, criteria: nice }).tier).toBe("highly_recommended");
    expect(recommend({ score: 60, criteria: nice }).tier).toBe("for_interview");
    expect(recommend({ score: 30, criteria: nice }).tier).toBe("not_for_interview");
  });
});

describe("compareReport", () => {
  const row = (id: string, tier: "highly_recommended" | "for_interview" | "not_for_interview", score: number) => ({
    id,
    tier,
    score,
    mustHaveAvg: 3,
    createdAt: "2026-01-01T00:00:00Z",
  });

  it("orders best tier first, then score, regardless of the gate", () => {
    const sorted = [
      row("d", "not_for_interview", 99),
      row("b", "for_interview", 70),
      row("a", "highly_recommended", 82),
      row("c", "for_interview", 75),
    ].sort(compareReport);
    expect(sorted.map((r) => r.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("breaks full ties by id so the order is stable", () => {
    const sorted = [row("z", "for_interview", 70), row("a", "for_interview", 70)].sort(compareReport);
    expect(sorted.map((r) => r.id)).toEqual(["a", "z"]);
  });
});

describe("isAiFit", () => {
  it("accepts only the three verdicts", () => {
    expect(["strong", "moderate", "weak"].every(isAiFit)).toBe(true);
    expect([undefined, null, "good", 3].some(isAiFit)).toBe(false);
  });
});
