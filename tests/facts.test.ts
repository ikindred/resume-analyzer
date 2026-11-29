import { describe, expect, it } from "vitest";
import { computeFacts, parseDuration } from "@/lib/scoring/facts";

/** Nov 2026: fixed so "Present" is deterministic. */
const NOW = new Date(Date.UTC(2026, 10, 15));

const months = (duration: string, now: Date = NOW): number | null => {
  const r = parseDuration(duration, now);
  return r ? r.end - r.start + 1 : null;
};

const role = (company: string, duration: string) => ({ company, duration });

describe("parseDuration — supported formats", () => {
  it.each<[string, number]>([
    ["Jan 2020 – Present", 83],
    ["2019-2021", 36],
    ["Mar 2018 to Aug 2019", 18],
    ["January 2020 - March 2021", 15],
    ["03/2018 - 08/2019", 18],
    ["03/2018-08/2019", 18],
    ["2018-03 – 2019-08", 18],
    ["Sept 2019 – Dec 2020", 16],
    ["Feb. 2017 – Nov. 2018", 22],
    ["2015 – Current", 143],
    ["Aug 2016 till date", 124],
    ["Aug 2016 to date", 124],
    ["jan 2020 - dec 2020", 12],
    ["Jan 2020 — Dec 2020", 12],
    ["Jun 2019 – Aug 2020 (1 yr 3 mos)", 15],
    ["May 2020 – Present (3 yrs)", 79],
    ["Oct 2014 – Oct 2014", 1],
    ["2020 – 2020", 12],
    ["2020 – Ongoing", 83],
    ["Mar 2018 until Aug 2019", 18],
  ])("%s → %i months", (input, expected) => {
    expect(months(input)).toBe(expected);
  });

  it("clamps a future year-only end to now", () => {
    expect(months("2025 – 2030")).toBe(23); // Jan 2025 → Nov 2026
  });
});

describe("parseDuration — unparseable", () => {
  it.each([
    "",
    "2019",
    "Jan 2020",
    "Present",
    "Dec 2020 - Jan 2020",
    "Jan 2020 – Feb 2020 – Mar 2020",
    "13/2020 - 01/2021",
    "Present - 2020",
    "Jan 2030 – Present",
    "sometime recently",
  ])("%j → null", (input) => {
    expect(parseDuration(input, NOW)).toBeNull();
  });
});

describe("computeFacts", () => {
  it("returns zeros for no experience", () => {
    expect(computeFacts([], { now: NOW })).toEqual({
      totalYears: 0,
      companyCount: 0,
      gaps: [],
      longestGapMonths: 0,
    });
  });

  it("sums a single role", () => {
    const f = computeFacts([role("Acme", "Jan 2020 – Dec 2021")], { now: NOW });
    expect(f.totalYears).toBe(2);
    expect(f.gaps).toEqual([]);
    expect(f.longestGapMonths).toBe(0);
  });

  it("treats back-to-back roles as continuous (no gap)", () => {
    const f = computeFacts(
      [role("A", "Jan 2018 – Dec 2018"), role("B", "Jan 2019 – Dec 2019")],
      { now: NOW },
    );
    expect(f.totalYears).toBe(2);
    expect(f.gaps).toEqual([]);
  });

  it("reports a gap with the company before it", () => {
    const f = computeFacts(
      [role("A Corp", "Jan 2018 – Dec 2018"), role("B Corp", "Apr 2019 – Mar 2020")],
      { now: NOW },
    );
    expect(f.totalYears).toBe(2);
    expect(f.gaps).toEqual([{ after: "A Corp", months: 3 }]);
    expect(f.longestGapMonths).toBe(3);
  });

  it("does not double-count overlapping roles", () => {
    const f = computeFacts(
      [role("A", "Jan 2018 – Dec 2019"), role("B", "Jun 2019 – Dec 2020")],
      { now: NOW },
    );
    expect(f.totalYears).toBe(3); // Jan 2018 → Dec 2020, not 43 months
    expect(f.gaps).toEqual([]);
  });

  it("handles a role nested inside another", () => {
    const f = computeFacts(
      [role("A", "Jan 2018 – Dec 2020"), role("B", "Mar 2019 – Jun 2019")],
      { now: NOW },
    );
    expect(f.totalYears).toBe(3);
  });

  it("is independent of input order", () => {
    const a = role("A", "Jan 2015 – Dec 2015");
    const b = role("B", "Jun 2017 – Dec 2017");
    expect(computeFacts([b, a], { now: NOW })).toEqual(
      computeFacts([a, b], { now: NOW }),
    );
  });

  it("attributes a gap to the role that ends the previous span", () => {
    const f = computeFacts(
      [
        role("A", "Jan 2015 – Dec 2016"),
        role("B", "Jun 2016 – Dec 2017"),
        role("C", "Jan 2019 – Dec 2019"),
      ],
      { now: NOW },
    );
    expect(f.gaps).toEqual([{ after: "B", months: 12 }]);
  });

  it("returns the longest of several gaps", () => {
    const f = computeFacts(
      [
        role("A", "Jan 2015 – Dec 2015"),
        role("B", "Apr 2016 – Dec 2016"), // 3 month gap
        role("C", "Aug 2017 – Dec 2017"), // 7 month gap
      ],
      { now: NOW },
    );
    expect(f.gaps?.map((g) => g.months)).toEqual([3, 7]);
    expect(f.longestGapMonths).toBe(7);
  });

  it("nulls date facts but keeps companyCount when a duration is unparseable", () => {
    const f = computeFacts(
      [role("Acme", "Jan 2020 – Dec 2020"), role("Beta Inc.", "sometime in 2021")],
      { now: NOW },
    );
    expect(f).toEqual({
      totalYears: null,
      companyCount: 2,
      gaps: null,
      longestGapMonths: null,
    });
  });

  it("counts distinct companies after normalising case and punctuation", () => {
    const f = computeFacts(
      [
        role("Acme Corp", "Jan 2015 – Dec 2015"),
        role("ACME CORP.", "Jan 2016 – Dec 2016"),
        role("  acme   corp ", "Jan 2017 – Dec 2017"),
        role("", "Jan 2018 – Dec 2018"),
        role("Globex", "Jan 2019 – Dec 2019"),
      ],
      { now: NOW },
    );
    expect(f.companyCount).toBe(2);
  });

  it("uses the injected `now` for Present", () => {
    const roles = [role("Acme", "Jan 2020 – Present")];
    expect(computeFacts(roles, { now: new Date(Date.UTC(2020, 11, 1)) }).totalYears).toBe(1);
    expect(computeFacts(roles, { now: new Date(Date.UTC(2021, 5, 1)) }).totalYears).toBe(1.5);
  });
});
