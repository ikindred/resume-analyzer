import { describe, expect, it } from "vitest";
import { EMPTY_HR_CRITERIA, type HrCriteria } from "@/lib/hrCriteria";
import { DEFAULT_WEIGHTS, explodeCriteria } from "@/lib/rag/requirements";

const criteria = (over: Partial<HrCriteria>): HrCriteria => ({ ...EMPTY_HR_CRITERIA, ...over });

describe("explodeCriteria", () => {
  it("maps each criteria list to a kind with default weights, in a stable order", () => {
    const rows = explodeCriteria(
      criteria({
        mustHaveSkills: ["React", "TypeScript"],
        niceToHaveSkills: ["Next.js"],
        softSkills: ["Communication"],
        personalityTraits: ["Curious"],
        achievements: ["Led a team of 5+"],
        schools: ["UP Diliman"],
        minYearsExperience: 3,
      }),
    );

    expect(rows.map((r) => [r.ordinal, r.kind, r.label, r.weight])).toEqual([
      [1, "must", "React", DEFAULT_WEIGHTS.must],
      [2, "must", "TypeScript", DEFAULT_WEIGHTS.must],
      [3, "yoe", "At least 3 years of experience", DEFAULT_WEIGHTS.yoe],
      [4, "nice", "Next.js", DEFAULT_WEIGHTS.nice],
      [5, "soft", "Communication", DEFAULT_WEIGHTS.soft],
      [6, "soft", "Curious", DEFAULT_WEIGHTS.soft],
      [7, "achievement", "Led a team of 5+", DEFAULT_WEIGHTS.achievement],
      [8, "school", "Graduated from UP Diliman", DEFAULT_WEIGHTS.school],
    ]);
  });

  it("turns a YOE threshold into a yoe row with min_value, and singularizes one year", () => {
    const [three] = explodeCriteria(criteria({ minYearsExperience: 3 }));
    expect(three).toMatchObject({ kind: "yoe", minValue: 3 });
    expect(explodeCriteria(criteria({ minYearsExperience: 1 }))[0].label).toBe(
      "At least 1 year of experience",
    );
  });

  it("skips a missing or zero YOE threshold", () => {
    expect(explodeCriteria(criteria({ minYearsExperience: 0 }))).toEqual([]);
    expect(explodeCriteria(criteria({ minYearsExperience: null }))).toEqual([]);
  });

  it("groups schools into ONE alternative row instead of one required row each", () => {
    const rows = explodeCriteria(criteria({ schools: ["UP Diliman", "Ateneo", "DLSU"] }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "school",
      label: "Graduated from one of: UP Diliman, Ateneo, DLSU",
    });
  });

  it("trims and de-duplicates labels case-insensitively within a kind", () => {
    const rows = explodeCriteria(
      criteria({ mustHaveSkills: [" React ", "react", "", "Node.js"], niceToHaveSkills: ["React"] }),
    );
    expect(rows.map((r) => `${r.kind}:${r.label}`)).toEqual(["must:React", "must:Node.js", "nice:React"]);
  });

  it("returns nothing for empty criteria and leaves facts-gates out", () => {
    expect(explodeCriteria(EMPTY_HR_CRITERIA)).toEqual([]);
    expect(
      explodeCriteria(criteria({ maxCompanies: 3, maxGapMonthsAfterCompany: 6, notes: "remote only" })),
    ).toEqual([]);
  });

  it("uses weights inside the 1..5 range the table allows", () => {
    for (const w of Object.values(DEFAULT_WEIGHTS)) {
      expect(w).toBeGreaterThanOrEqual(1);
      expect(w).toBeLessThanOrEqual(5);
    }
  });
});
