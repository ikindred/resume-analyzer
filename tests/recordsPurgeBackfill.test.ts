import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillLegacy, legacyRowToRecords, type LegacyRow } from "@/lib/records/backfill";
import { purgeExpired } from "@/lib/records/purge";
import { fakeDb, fakePool } from "./helpers/fakeDb";

const NOW = new Date("2026-11-29T00:00:00Z");

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("purgeExpired", () => {
  const counts = { candidates: 2, resumes: 3, applications: 4 };

  it("deletes candidates retained until before today (resumes and applications cascade)", async () => {
    const { db, calls } = fakeDb(() => [counts]);

    const out = await purgeExpired(db, "2026-11-29");

    expect(out).toEqual(counts);
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toBe("DELETE FROM candidates WHERE retain_until < $1::date");
    expect(calls[1].values).toEqual(["2026-11-29"]);
  });

  it("dry run counts but deletes nothing", async () => {
    const { db, calls } = fakeDb(() => [counts]);
    expect(await purgeExpired(db, "2026-11-29", { dryRun: true })).toEqual(counts);
    expect(calls).toHaveLength(1);
  });

  it("skips the delete when nothing expired", async () => {
    const { db, calls } = fakeDb(() => [{ candidates: 0, resumes: 0, applications: 0 }]);
    await purgeExpired(db, "2026-11-29");
    expect(calls).toHaveLength(1);
  });

  it("never matches NULL retain_until (legacy rows without a date are kept)", async () => {
    const { db, calls } = fakeDb(() => [counts]);
    await purgeExpired(db, "2026-11-29");
    expect(calls[1].text).toContain("retain_until < $1::date");
    expect(calls[1].text).not.toMatch(/IS NULL/i);
  });
});

const legacyAnalysis = {
  candidateName: "Jane Doe",
  contactInfo: { email: "", phone: "", location: "" },
  summary: "Engineer",
  skills: ["React"],
  experience: [
    { title: "Dev", company: "Acme", duration: "Jan 2020 - Dec 2020" },
    { title: "Dev", company: "Beta", duration: "Jan 2021 - Dec 2021" },
  ],
  education: [],
  certificates: [],
  trainings: [],
  criteriaRatings: [{ criterion: "React", rating: 5, evidence: "x" }],
  goodThings: ["g"],
  badThings: [],
  assessment: { strengths: "s", concerns: "c", fitScore: 8, justification: "j" },
  recommendation: "Strong Candidate",
};

const legacyRow = (over: Partial<LegacyRow> = {}): LegacyRow => ({
  id: "11111111-1111-1111-1111-111111111111",
  job_description_id: "22222222-2222-2222-2222-222222222222",
  file_name: "jane.pdf",
  rank_score: 88,
  analysis: legacyAnalysis,
  created_at: NOW,
  ...over,
});

describe("legacyRowToRecords", () => {
  it("maps a saved row to candidate, legacy resume and application", () => {
    const out = legacyRowToRecords(legacyRow(), NOW);

    expect(out.candidate).toEqual({
      fullName: "Jane Doe",
      email: "",
      phone: "",
      location: "",
      consentAt: null,
      retainUntil: "2027-11-29",
    });
    expect(out.resume).toMatchObject({
      fileName: "jane.pdf",
      fileSha256: "legacy:11111111-1111-1111-1111-111111111111",
      rawText: "",
      legacy: true,
    });
    expect(out.resume.facts).toMatchObject({ companyCount: 2 });
    expect(out.application).toMatchObject({
      jobDescriptionId: "22222222-2222-2222-2222-222222222222",
      rankScore: 88,
      summary: { fitScore: 8, recommendation: "Strong Candidate" },
    });
  });

  it("keeps the resume body but not contact or the screening result", () => {
    const { extracted } = legacyRowToRecords(legacyRow(), NOW).resume;
    expect(extracted).toMatchObject({ candidateName: "Jane Doe", skills: ["React"] });
    for (const key of ["contactInfo", "criteriaRatings", "assessment", "recommendation"]) {
      expect(extracted).not.toHaveProperty(key);
    }
  });

  it("has no application when the saved row was not linked to a job", () => {
    expect(legacyRowToRecords(legacyRow({ job_description_id: null }), NOW).application).toBeNull();
  });

  it("tolerates a malformed analysis instead of throwing", () => {
    for (const analysis of [null, "text", 42, {}, { experience: "nope" }]) {
      expect(() => legacyRowToRecords(legacyRow({ analysis }), NOW)).not.toThrow();
    }
    expect(legacyRowToRecords(legacyRow({ analysis: null }), NOW).candidate.fullName).toBe("");
  });
});

describe("backfillLegacy", () => {
  /** Answers the SELECT, then each row's inserts; `existing` resume ids simulate prior runs. */
  function setup(rows: LegacyRow[], resumeResults: Array<string | null>) {
    let resumeCall = 0;
    return fakePool((call) => {
      if (call.text.includes("FROM saved_candidates")) return rows;
      if (call.text.includes("INSERT INTO candidates")) return [{ id: "cand", created: true }];
      if (call.text.includes("INSERT INTO resumes")) {
        const id = resumeResults[resumeCall++];
        return id ? [{ id }] : [];
      }
      if (call.text.includes("INSERT INTO applications")) return [{ id: "app" }];
      return [];
    });
  }

  it("only selects saved rows that have no legacy resume yet (idempotent re-runs)", async () => {
    const { pool, calls } = setup([], []);
    await backfillLegacy(pool, { now: NOW });
    expect(calls[0].text).toContain("NOT EXISTS");
    expect(calls[0].text).toContain("'legacy:' || s.id::text");
  });

  it("creates candidate, resume and application per row and counts them", async () => {
    const { pool } = setup(
      [legacyRow(), legacyRow({ id: "33333333-3333-3333-3333-333333333333", job_description_id: null })],
      ["res-1", "res-2"],
    );

    const out = await backfillLegacy(pool, { now: NOW });

    expect(out).toEqual({
      scanned: 2,
      candidatesCreated: 2,
      resumes: 2,
      applications: 1,
      skipped: 0,
      failed: 0,
    });
  });

  it("skips a row another run already backfilled and rolls its transaction back", async () => {
    const { pool, statements } = setup([legacyRow()], [null]);

    const out = await backfillLegacy(pool, { now: NOW });

    expect(out).toMatchObject({ scanned: 1, resumes: 0, skipped: 1, failed: 0 });
    expect(statements()).toContain("ROLLBACK");
  });

  it("counts a failing row and carries on with the rest", async () => {
    let candidateCalls = 0;
    const { pool } = fakePool((call) => {
      if (call.text.includes("FROM saved_candidates")) {
        return [legacyRow(), legacyRow({ id: "33333333-3333-3333-3333-333333333333" })];
      }
      if (call.text.includes("INSERT INTO candidates")) {
        if (candidateCalls++ === 0) throw new Error("bad row");
        return [{ id: "cand", created: true }];
      }
      if (call.text.includes("INSERT INTO resumes")) return [{ id: "res" }];
      if (call.text.includes("INSERT INTO applications")) return [{ id: "app" }];
      return [];
    });

    const out = await backfillLegacy(pool, { now: NOW });

    expect(out).toMatchObject({ scanned: 2, failed: 1, resumes: 1 });
  });

  it("dry run counts pending rows and writes nothing", async () => {
    const { pool, calls } = setup([legacyRow(), legacyRow()], []);

    const out = await backfillLegacy(pool, { dryRun: true, now: NOW });

    expect(out).toMatchObject({ scanned: 2, resumes: 0, candidatesCreated: 0 });
    expect(calls.filter((c) => /INSERT|BEGIN/.test(c.text))).toHaveLength(0);
  });

  it("never modifies saved_candidates", async () => {
    const { pool, calls } = setup([legacyRow()], ["res-1"]);
    await backfillLegacy(pool, { now: NOW });
    const writesToLegacy = calls.filter(
      (c) => /(INSERT INTO|UPDATE|DELETE FROM)\s+saved_candidates/i.test(c.text),
    );
    expect(writesToLegacy).toHaveLength(0);
  });
});
