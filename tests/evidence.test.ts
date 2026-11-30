import { describe, expect, it } from "vitest";
import { getApplicationDetail } from "@/lib/records/applicationDetail";
import { chunkTag, getEvidenceChunks } from "@/lib/records/evidence";
import { fakeDb, type RowHandler } from "./helpers/fakeDb";

describe("chunkTag", () => {
  it("uses the display tag and appends the job title", () => {
    expect(chunkTag("experience", 2, { tag: "exp-1", title: "Lead Engineer" })).toBe("#exp-1 · Lead Engineer");
  });

  it("falls back to the company, then to section-ordinal", () => {
    expect(chunkTag("experience", 2, { tag: "exp-2", company: "Acme" })).toBe("#exp-2 · Acme");
    expect(chunkTag("skills", 5, { tag: "skills" })).toBe("#skills");
    expect(chunkTag("project", 3, null)).toBe("#project-3");
  });
});

describe("getEvidenceChunks", () => {
  it("does not query for no ids", async () => {
    const { db, calls } = fakeDb();
    expect(await getEvidenceChunks(db, "res-1", [])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("scopes to the resume, dedupes ids and returns numeric ids with tags", async () => {
    const { db, calls } = fakeDb(() => [
      { id: "11", section: "experience", ordinal: 1, content: "Led React.", meta: { tag: "exp-1", title: "Lead" } },
    ]);
    const chunks = await getEvidenceChunks(db, "res-1", [11, 11, 12]);
    expect(calls[0].text).toContain("resume_id = $1");
    expect(calls[0].values).toEqual(["res-1", [11, 12]]);
    expect(chunks).toEqual([
      { id: 11, section: "experience", ordinal: 1, content: "Led React.", tag: "#exp-1 · Lead" },
    ]);
  });
});

const handler: RowHandler = (call) => {
  if (call.text.includes("JOIN job_descriptions j ON j.id = a.job_description_id")) {
    return [{ job_description_id: "job-1", candidate_id: "cand-a1", title: "Senior Dev" }];
  }
  if (call.text.includes("FROM job_requirements")) {
    return [{ id: "r1", ordinal: 1, label: "React", kind: "must", weight: 5, version: 1, current_version: 1 }];
  }
  if (call.text.includes("JOIN candidates c")) {
    return [
      {
        id: "a1", candidate_id: "cand-a1", resume_id: "res-a1", full_name: "Jane Doe", email: "jane@example.com",
        phone: "0917", status: "screened", rank_score: 88, gated: false, recruiter_rating: null, source: "upload",
        summary: { strengths: ["s"], concerns: [] }, created_at: new Date("2026-01-02T00:00:00Z"), file_name: "a1.pdf",
        facts: { totalYears: 7.2, companyCount: 3, longestGapMonths: 4 }, extracted: { candidateName: "Jane Doe" },
      },
      {
        id: "a2", candidate_id: "cand-a2", resume_id: "res-a2", full_name: "Other", email: null, phone: null,
        status: "screened", rank_score: 60, gated: true, recruiter_rating: null, source: "upload", summary: null,
        created_at: new Date("2026-01-03T00:00:00Z"), file_name: "a2.pdf", facts: null, extracted: null,
      },
    ];
  }
  if (call.text.includes("FROM criterion_scores")) {
    return [
      { application_id: "a1", requirement_id: "r1", rating: 5, confidence: 0.9, evidence_chunk_ids: ["11"], rationale: "ok" },
    ];
  }
  if (call.text.includes("FROM resume_chunks")) {
    return [{ id: "11", section: "experience", ordinal: 1, content: "Led React.", meta: { tag: "exp-1", title: "Lead" } }];
  }
  if (call.text.includes("FROM candidates WHERE id")) {
    return [{ id: "cand-a1", full_name: "Jane Doe", email: "jane@example.com", phone: "0917", location: "Makati" }];
  }
  if (call.text.includes("count(*)::int AS n FROM applications")) return [{ n: 1 }];
  return [];
};

describe("getApplicationDetail", () => {
  it("returns rank, passed count, cited chunks, full contact and other applications", async () => {
    const { db, calls } = fakeDb(handler);
    const detail = await getApplicationDetail(db, "a1");
    expect(detail?.job).toEqual({ id: "job-1", title: "Senior Dev" });
    expect(detail?.item).toMatchObject({ rank: 1, applicationId: "a1", facts: { totalYears: 7.2, companyCount: 3 } });
    expect(detail?.item.criteria?.[0].evidenceChunkIds).toEqual([11]);
    expect(detail?.passedCount).toBe(1);
    expect(detail?.screenedCount).toBe(2);
    expect(detail?.chunks.map((c) => c.tag)).toEqual(["#exp-1 · Lead"]);
    expect(detail?.contact).toEqual({ fullName: "Jane Doe", email: "jane@example.com", phone: "0917", location: "Makati" });
    expect(detail?.otherApplications).toBe(1);
    // The resume body is only selected for the requested application.
    const apps = calls.find((c) => c.text.includes("JOIN candidates c"))!;
    expect(apps.text).toContain("CASE WHEN a.id =");
  });

  it("is null for an unknown application", async () => {
    expect(await getApplicationDetail(fakeDb().db, "nope")).toBeNull();
  });

  it("is null while the application is not scored yet", async () => {
    const unscored: RowHandler = (call, i) => (call.text.includes("JOIN candidates c") ? [] : handler(call, i));
    expect(await getApplicationDetail(fakeDb(unscored).db, "a1")).toBeNull();
  });
});
