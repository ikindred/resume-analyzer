import { describe, expect, it } from "vitest";
import {
  EMPTY_HR_CRITERIA,
  linesToList,
  parseHrCriteriaJson,
} from "@/lib/hrCriteria";

describe("parseHrCriteriaJson", () => {
  it("returns empty criteria for null, blank, garbage and non-objects", () => {
    for (const raw of [null, undefined, "", "   ", "not json", "42", "null"]) {
      expect(parseHrCriteriaJson(raw)).toEqual(EMPTY_HR_CRITERIA);
    }
  });

  it("drops legacy minAge/maxAge from old saved JSON and keeps the rest", () => {
    const parsed = parseHrCriteriaJson(
      JSON.stringify({
        mustHaveSkills: ["React"],
        minAge: 25,
        maxAge: 35,
        minYearsExperience: 3,
        notes: "keep",
      }),
    );
    expect(parsed).toEqual({
      ...EMPTY_HR_CRITERIA,
      mustHaveSkills: ["React"],
      minYearsExperience: 3,
      notes: "keep",
    });
    expect(parsed).not.toHaveProperty("minAge");
    expect(parsed).not.toHaveProperty("maxAge");
    expect(JSON.stringify(parsed)).not.toMatch(/age/i);
  });

  it("sanitises wrong types field by field", () => {
    const parsed = parseHrCriteriaJson(
      JSON.stringify({ mustHaveSkills: "React", maxCompanies: "3", notes: 5 }),
    );
    expect(parsed.mustHaveSkills).toEqual([]);
    expect(parsed.maxCompanies).toBeNull();
    expect(parsed.notes).toBe("");
  });
});

describe("linesToList", () => {
  it("splits on newlines and commas and trims", () => {
    expect(linesToList("a, b\n c ,,\n")).toEqual(["a", "b", "c"]);
  });
});
