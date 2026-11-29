import { describe, expect, it } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import {
  buildApplicationSummary,
  listApplications,
  updateApplication,
  upsertApplication,
} from "@/lib/records/applications";
import { getCandidate, upsertCandidate } from "@/lib/records/candidates";
import { hashEmail } from "@/lib/records/identity";
import { createResume, findResumeBySha } from "@/lib/records/resumes";
import { fakeDb } from "./helpers/fakeDb";

const base = {
  fullName: "Jane Doe",
  email: "",
  phone: "",
  location: "",
  consentAt: new Date("2026-11-29T00:00:00Z"),
  retainUntil: "2027-11-29",
};

describe("upsertCandidate", () => {
  it("dedupes by email hash with one atomic ON CONFLICT statement", async () => {
    const { db, calls } = fakeDb(() => [{ id: "c1", created: true }]);

    const out = await upsertCandidate(db, { ...base, email: "Jane@Example.com" });

    expect(out).toEqual({ id: "c1", created: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("ON CONFLICT (email_hash) DO UPDATE");
    expect(calls[0].values[1]).toBe("jane@example.com");
    expect(calls[0].values[2]).toBe(hashEmail("jane@example.com"));
  });

  it("sends the same hash for the same email in any case", async () => {
    const { db, calls } = fakeDb(() => [{ id: "c1", created: false }]);
    await upsertCandidate(db, { ...base, email: "jane@example.com" });
    await upsertCandidate(db, { ...base, email: " JANE@EXAMPLE.COM " });
    expect(calls[0].values[2]).toBe(calls[1].values[2]);
  });

  it("keeps existing values, keeps first consent and only moves retain_until later", async () => {
    const { db, calls } = fakeDb(() => [{ id: "c1", created: false }]);
    await upsertCandidate(db, { ...base, email: "jane@example.com" });
    const sql = calls[0].text;
    expect(sql).toContain("COALESCE(candidates.consent_at, EXCLUDED.consent_at)");
    expect(sql).toContain("GREATEST(candidates.retain_until, EXCLUDED.retain_until)");
    expect(sql).toContain("COALESCE(NULLIF(EXCLUDED.phone, ''), candidates.phone)");
  });

  it("without an email, matches an existing candidate on normalized name AND phone", async () => {
    const { db, calls } = fakeDb(() => [{ id: "c9" }]);

    const out = await upsertCandidate(db, {
      ...base,
      fullName: "  JANE  Doe ",
      phone: "+63 917-123-4567",
    });

    expect(out).toEqual({ id: "c9", created: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("regexp_replace(phone");
    expect(calls[0].values.slice(0, 2)).toEqual(["jane doe", "639171234567"]);
  });

  it("without an email and no name+phone match, inserts a new candidate with NULL email_hash", async () => {
    const { db, calls } = fakeDb((call) =>
      call.text.includes("INSERT INTO candidates") ? [{ id: "new" }] : [],
    );

    const out = await upsertCandidate(db, { ...base, phone: "0917 123 4567" });

    expect(out).toEqual({ id: "new", created: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toContain("NULL, $3");
  });

  it("never merges on a name alone", async () => {
    const { db, calls } = fakeDb(() => [{ id: "new" }]);

    const out = await upsertCandidate(db, { ...base, fullName: "Jane Doe" });

    expect(out.created).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("INSERT INTO candidates");
    expect(calls[0].text).not.toContain("UPDATE candidates");
  });

  it("never merges on a phone too short to identify anyone", async () => {
    const { db, calls } = fakeDb(() => [{ id: "new" }]);
    await upsertCandidate(db, { ...base, phone: "12345" });
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("INSERT INTO candidates");
  });
});

describe("getCandidate", () => {
  it("returns the full row including contact, or null", async () => {
    const row = { id: "c1", full_name: "Jane Doe", email: "jane@example.com", phone: "0917" };
    expect((await getCandidate(fakeDb(() => [row]).db, "c1"))?.email).toBe("jane@example.com");
    expect(await getCandidate(fakeDb().db, "missing")).toBeNull();
  });
});

describe("resumes", () => {
  const input = {
    candidateId: "c1",
    fileName: "jane.pdf",
    fileSha256: "abc123",
    rawText: "text",
    ocr: false,
    extracted: { candidateName: "Jane Doe" },
    facts: { totalYears: 1, companyCount: 1, gaps: [], longestGapMonths: null },
  };

  it("createResume is keyed on file_sha256, so one file is one row even under concurrency", async () => {
    const { db, calls } = fakeDb(() => [{ id: "r1", candidate_id: "c1", created: false }]);

    const out = await createResume(db, input);

    expect(calls[0].text).toContain("ON CONFLICT (file_sha256)");
    expect(out).toEqual({ id: "r1", candidateId: "c1", created: false });
  });

  it("findResumeBySha maps a stored row and returns null for an unknown hash", async () => {
    const stored = {
      id: "r1",
      candidate_id: "c1",
      file_name: "jane.pdf",
      file_sha256: "abc123",
      raw_text: "text",
      ocr: true,
      legacy: false,
      extracted: { candidateName: "Jane Doe" },
      facts: input.facts,
    };
    const found = await findResumeBySha(fakeDb(() => [stored]).db, "abc123");
    expect(found).toMatchObject({ id: "r1", candidateId: "c1", rawText: "text", ocr: true });
    expect(await findResumeBySha(fakeDb().db, "nope")).toBeNull();
  });
});

describe("applications", () => {
  it("upsert is one row per candidate+job and never overwrites the recruiter's decisions", async () => {
    const { db, calls } = fakeDb(() => [{ id: "a1" }]);

    const out = await upsertApplication(db, {
      candidateId: "c1",
      jobDescriptionId: "j1",
      resumeId: "r1",
      rankScore: 80,
      summary: null,
    });

    expect(out).toEqual({ id: "a1" });
    const sql = calls[0].text;
    expect(sql).toContain("ON CONFLICT (candidate_id, job_description_id) DO UPDATE");
    const update = sql.slice(sql.indexOf("DO UPDATE"));
    expect(update).not.toMatch(/\bstatus\b/);
    expect(update).not.toMatch(/recruiter_rating/);
  });

  it("updateApplication changes only the provided fields", async () => {
    const row = {
      id: "a1",
      candidate_id: "c1",
      job_description_id: "j1",
      status: "offer",
      rank_score: 80,
      gated: false,
      recruiter_rating: 4,
      updated_at: new Date(),
    };
    const { db, calls } = fakeDb(() => [row]);

    const out = await updateApplication(db, "a1", { status: "offer" });

    expect(out).toMatchObject({ id: "a1", status: "offer", recruiterRating: 4 });
    expect(calls[0].text).toContain("status = $2");
    expect(calls[0].text).not.toContain("recruiter_rating = $");
    expect(calls[0].values).toEqual(["a1", "offer"]);
  });

  it("updateApplication can clear the rating with null", async () => {
    const { db, calls } = fakeDb(() => [{ id: "a1" }]);
    await updateApplication(db, "a1", { recruiterRating: null });
    expect(calls[0].text).toContain("recruiter_rating = $2");
    expect(calls[0].values).toEqual(["a1", null]);
  });

  it("updateApplication returns null for an unknown id", async () => {
    expect(await updateApplication(fakeDb().db, "nope", { status: "rejected" })).toBeNull();
  });

  it("listApplications returns masked contact only", async () => {
    const { db } = fakeDb(() => [
      {
        id: "a1",
        candidate_id: "c1",
        full_name: "Jane Doe",
        email: "jane.doe@example.com",
        phone: "+63 917 123 4567",
        status: "screened",
        rank_score: 91,
        gated: false,
        recruiter_rating: null,
        source: "upload",
        created_at: new Date(),
      },
    ]);

    const [item] = await listApplications(db, "j1");

    expect(item.email).toBe("j***@example.com");
    expect(item.phone).toBe("***67");
    expect(JSON.stringify(item)).not.toContain("jane.doe@example.com");
  });

  it("buildApplicationSummary keeps the narrative and tolerates missing fields", () => {
    const full = {
      assessment: { strengths: "S", concerns: "C", fitScore: 7 },
      goodThings: ["g"],
      badThings: ["b"],
      recommendation: "Strong Candidate",
      criteriaRatings: [{ criterion: "React", rating: 5, evidence: "e" }],
    } as unknown as ResumeAnalysis;
    expect(buildApplicationSummary(full)).toMatchObject({
      strengths: "S",
      concerns: "C",
      fitScore: 7,
      recommendation: "Strong Candidate",
    });
    expect(buildApplicationSummary({} as ResumeAnalysis)).toMatchObject({
      strengths: "",
      goodThings: [],
      fitScore: 0,
    });
  });
});
