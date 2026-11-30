import { describe, expect, it } from "vitest";
import { getJobRequirements } from "@/lib/records/jobs";
import { getPoolCounts, listPoolCandidates } from "@/lib/records/talentPool";
import { fakeDb } from "./helpers/fakeDb";

describe("listPoolCandidates", () => {
  it("maps rows, hides expired records in SQL and trims the skill list", async () => {
    const { db, calls } = fakeDb(() => [
      {
        candidate_id: "c1",
        full_name: " Jane Doe ",
        application_id: "a1",
        job_description_id: "j1",
        status: "shortlisted",
        rank_score: 88,
        last_screened: new Date("2026-11-01T00:00:00Z"),
        facts: { totalYears: 6.1 },
        latest_title: " Senior Web Developer ",
        skills: ["React", "Node.js", "", 7, "SQL", "A", "B", "C", "D"],
      },
      {
        candidate_id: "c2",
        full_name: null,
        application_id: null,
        job_description_id: null,
        status: null,
        rank_score: null,
        last_screened: null,
        facts: null,
        latest_title: null,
        skills: null,
      },
    ]);
    const [first, second] = await listPoolCandidates(db);
    expect(calls[0].text).toContain("retain_until >= CURRENT_DATE");
    expect(first).toMatchObject({
      candidateId: "c1",
      fullName: "Jane Doe",
      title: "Senior Web Developer",
      totalYears: 6.1,
      lastScore: 88,
      lastScreenedAt: "2026-11-01T00:00:00.000Z",
    });
    expect(first.skills).toEqual(["React", "Node.js", "SQL", "A", "B", "C"]);
    expect(second).toMatchObject({ fullName: "", title: "", totalYears: null, skills: [], lastScreenedAt: null });
  });
});

describe("getPoolCounts", () => {
  it("returns candidate and indexed-resume counts, zero when empty", async () => {
    expect(await getPoolCounts(fakeDb(() => [{ candidates: 12, indexed: 30 }]).db)).toEqual({
      candidates: 12,
      resumesIndexed: 30,
    });
    expect(await getPoolCounts(fakeDb().db)).toEqual({ candidates: 0, resumesIndexed: 0 });
  });
});

describe("getJobRequirements", () => {
  it("reads one job's requirement rows in order", async () => {
    const { db, calls } = fakeDb(() => [
      { id: "r1", ordinal: 1, kind: "must", label: "React", weight: 5, min_value: null },
      { id: "r2", ordinal: 2, kind: "yoe", label: "5 years", weight: 4, min_value: 5 },
    ]);
    const rows = await getJobRequirements(db, "job-1");
    expect(calls[0].values).toEqual(["job-1"]);
    expect(rows).toEqual([
      { id: "r1", ordinal: 1, kind: "must", label: "React", weight: 5, minValue: null },
      { id: "r2", ordinal: 2, kind: "yoe", label: "5 years", weight: 4, minValue: 5 },
    ]);
  });
});
