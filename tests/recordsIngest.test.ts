import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";

vi.mock("@/lib/ingest/readResume", () => ({ readResume: vi.fn() }));
vi.mock("@/lib/rag/embedResume", () => ({ embedResume: vi.fn() }));
// Settings come from the DB in production; these tests only care about the records writes.
vi.mock("@/lib/settings/settings", () => ({ loadEffectiveEnv: vi.fn(async () => process.env) }));

import { readResume } from "@/lib/ingest/readResume";
import { embedResume } from "@/lib/rag/embedResume";
import {
  fromStoredBody,
  loadOrReadResume,
  persistResume,
  toStoredBody,
  type LoadedResume,
} from "@/lib/records/ingest";
import { sha256Hex } from "@/lib/records/identity";
import type { ResumeRow } from "@/lib/records/resumes";
import { fakeDb, fakePool } from "./helpers/fakeDb";

const read = vi.mocked(readResume);
const embed = vi.mocked(embedResume);

const pdf = (name = "jane.pdf", body = "resume bytes") =>
  new File([body], name, { type: "application/pdf" });

const NOW = new Date("2026-11-29T08:00:00Z");

const analysis = {
  candidateName: "Jane Doe",
  contactInfo: { email: "jane@example.com", phone: "+63 917 123 4567", location: "Manila" },
  summary: "Engineer",
  skills: ["React"],
  experience: [{ title: "Dev", company: "Acme", duration: "Jan 2020 - Dec 2020" }],
  education: [],
  certificates: [],
  trainings: [],
  criteriaRatings: [{ criterion: "React", rating: 5, evidence: "x" }],
  goodThings: ["g"],
  badThings: [],
  assessment: { strengths: "s", concerns: "c", fitScore: 8, justification: "j" },
  recommendation: "Strong Candidate",
} as unknown as ResumeAnalysis;

const fresh: Extract<LoadedResume, { ok: true }> = {
  ok: true,
  kind: "pdf",
  sha256: "sha-1",
  text: "RAW TEXT",
  ocr: false,
  buffer: Buffer.from("x"),
  cached: null,
};

const storedRow: ResumeRow = {
  id: "res-1",
  candidateId: "cand-1",
  fileName: "old.pdf",
  fileSha256: "sha-1",
  rawText: "STORED TEXT",
  ocr: false,
  legacy: false,
  extracted: { candidateName: "Jane Doe" },
  facts: { totalYears: 1, companyCount: 1, gaps: [], longestGapMonths: null },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadOrReadResume", () => {
  it("reuses a stored resume by sha256: no read, no OCR, no re-extraction", async () => {
    const { db, calls } = fakeDb(() => [
      {
        id: "res-1",
        candidate_id: "cand-1",
        file_name: "old.pdf",
        file_sha256: "x",
        raw_text: "STORED TEXT",
        ocr: true,
        legacy: false,
        extracted: { candidateName: "Jane Doe" },
        facts: storedRow.facts,
      },
    ]);

    const out = await loadOrReadResume(pdf("again.pdf", "same bytes"), db);

    expect(read).not.toHaveBeenCalled();
    expect(calls[0].values).toEqual([sha256Hex("same bytes")]);
    expect(out).toMatchObject({ ok: true, text: "STORED TEXT", ocr: true, buffer: null });
    expect(out.ok && out.cached?.id).toBe("res-1");
  });

  it("reads the file when the hash is unknown and returns the hash for storage", async () => {
    read.mockResolvedValue({
      ok: true,
      kind: "pdf",
      buffer: Buffer.from("b"),
      text: "fresh",
      ocr: false,
    });

    const out = await loadOrReadResume(pdf("a.pdf", "bytes"), fakeDb().db);

    expect(read).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ ok: true, text: "fresh", cached: null, sha256: sha256Hex("bytes") });
  });

  it("still screens when the lookup fails (logged, treated as a miss)", async () => {
    const failing = {
      query: vi.fn().mockRejectedValue(new Error("db down")),
    } as unknown as Parameters<typeof loadOrReadResume>[1];
    read.mockResolvedValue({
      ok: true,
      kind: "pdf",
      buffer: Buffer.from("b"),
      text: "fresh",
      ocr: false,
    });

    const out = await loadOrReadResume(pdf(), failing);

    expect(out).toMatchObject({ ok: true, text: "fresh", cached: null });
    expect(console.error).toHaveBeenCalled();
  });

  it("works without a database", async () => {
    read.mockResolvedValue({
      ok: true,
      kind: "pdf",
      buffer: Buffer.from("b"),
      text: "fresh",
      ocr: false,
    });
    expect(await loadOrReadResume(pdf(), null)).toMatchObject({ ok: true, cached: null });
  });

  it("returns the canonical error for a bad type without hashing or querying", async () => {
    read.mockResolvedValue({ ok: false, status: 400, error: "Invalid file type." });
    const { db, calls } = fakeDb();

    const out = await loadOrReadResume(
      new File(["x"], "notes.txt", { type: "text/plain" }),
      db,
    );

    expect(out).toEqual({ ok: false, status: 400, error: "Invalid file type." });
    expect(calls).toHaveLength(0);
  });
});

describe("stored body", () => {
  it("toStoredBody drops contact and the screening result", () => {
    const stored = toStoredBody(analysis);
    expect(stored).not.toHaveProperty("contactInfo");
    expect(stored).not.toHaveProperty("criteriaRatings");
    expect(stored).not.toHaveProperty("assessment");
    expect(stored).toMatchObject({ candidateName: "Jane Doe", skills: ["React"] });
  });

  it("fromStoredBody restores a screenable body with blank contact", () => {
    const body = fromStoredBody({ ...storedRow, extracted: toStoredBody(analysis) });
    expect(body.candidateName).toBe("Jane Doe");
    expect(body.contactInfo).toEqual({ email: "", phone: "", location: "" });
  });
});

describe("persistResume", () => {
  it("reports not persisted without a database", async () => {
    const out = await persistResume(null, { fileName: "a.pdf", loaded: fresh, analysis });
    expect(out).toEqual({ persisted: false, error: "Database is not configured." });
  });

  it("stores candidate then resume in one transaction, contact only on the candidate", async () => {
    const { pool, calls, statements } = fakePool((call) => {
      if (call.text.includes("INSERT INTO candidates")) return [{ id: "cand-1", created: true }];
      if (call.text.includes("INSERT INTO resumes")) {
        return [{ id: "res-1", candidate_id: "cand-1", created: true }];
      }
      return [];
    });

    const out = await persistResume(pool, {
      fileName: "jane.pdf",
      loaded: fresh,
      analysis,
      now: NOW,
    });

    expect(out).toEqual({
      persisted: true,
      candidateId: "cand-1",
      resumeId: "res-1",
      deduped: false,
    });
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");

    const candidate = calls.find((c) => c.text.includes("INSERT INTO candidates"))!;
    expect(candidate.values).toEqual([
      "Jane Doe",
      "jane@example.com",
      sha256Hex("jane@example.com"),
      "+63 917 123 4567",
      "Manila",
      NOW,
      "2027-11-29",
    ]);

    const resume = calls.find((c) => c.text.includes("INSERT INTO resumes"))!;
    expect(resume.values[2]).toBe("sha-1");
    expect(resume.values[3]).toBe("RAW TEXT");
    expect(resume.values[6]).not.toHaveProperty("contactInfo");
    expect(resume.values[7]).toMatchObject({ companyCount: 1, totalYears: 1 });
  });

  it("reports deduped when a parallel upload already created the same resume", async () => {
    const { pool } = fakePool((call) => {
      if (call.text.includes("INSERT INTO candidates")) return [{ id: "cand-2", created: true }];
      if (call.text.includes("INSERT INTO resumes")) {
        return [{ id: "res-1", candidate_id: "cand-1", created: false }];
      }
      return [];
    });

    const out = await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis });

    expect(out).toEqual({
      persisted: true,
      candidateId: "cand-1",
      resumeId: "res-1",
      deduped: true,
    });
  });

  it("for a stored resume only extends retention: no new candidate or resume", async () => {
    const { pool, calls } = fakePool();

    const out = await persistResume(pool, {
      fileName: "again.pdf",
      loaded: { ...fresh, cached: storedRow },
      analysis,
      now: NOW,
    });

    expect(out).toEqual({
      persisted: true,
      candidateId: "cand-1",
      resumeId: "res-1",
      deduped: true,
    });
    const writes = calls.filter((c) => /INSERT|UPDATE/.test(c.text));
    expect(writes).toHaveLength(1);
    expect(writes[0].text).toContain("UPDATE candidates");
    expect(writes[0].text).toContain("GREATEST(retain_until");
    expect(writes[0].values).toEqual(["cand-1", NOW, "2027-11-29"]);
  });

  it("never throws: a database error rolls back and is reported as not persisted", async () => {
    const { pool, statements } = fakePool((call) => {
      if (call.text.includes("INSERT INTO candidates")) throw new Error("boom");
      return [];
    });

    const out = await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis });

    expect(out).toEqual({ persisted: false, error: "Could not save applicant record." });
    expect(statements()).toContain("ROLLBACK");
    expect(statements()).not.toContain("COMMIT");
  });

  describe("embedding", () => {
    const created = (call: { text: string }) =>
      call.text.includes("INSERT INTO candidates")
        ? [{ id: "cand-1", created: true }]
        : call.text.includes("INSERT INTO resumes")
          ? [{ id: "res-1", candidate_id: "cand-1", created: true }]
          : [];

    it("embeds a newly created resume once, after COMMIT", async () => {
      const { pool, statements } = fakePool(created);
      embed.mockImplementation(async () => {
        expect(statements().at(-1)).toBe("COMMIT");
        return { status: "embedded", chunks: 5, model: "m" };
      });

      const out = await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis });

      expect(out).toMatchObject({ persisted: true, resumeId: "res-1", deduped: false });
      expect(embed).toHaveBeenCalledTimes(1);
      expect(embed).toHaveBeenCalledWith(pool, "res-1");
    });

    it("does not embed a stored resume (same file uploaded again)", async () => {
      const { pool } = fakePool();

      await persistResume(pool, { fileName: "a.pdf", loaded: { ...fresh, cached: storedRow }, analysis });

      expect(embed).not.toHaveBeenCalled();
    });

    it("does not embed when a parallel upload already created the resume", async () => {
      const { pool } = fakePool((call) =>
        call.text.includes("INSERT INTO resumes")
          ? [{ id: "res-1", candidate_id: "cand-1", created: false }]
          : call.text.includes("INSERT INTO candidates")
            ? [{ id: "cand-2", created: true }]
            : [],
      );

      await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis });

      expect(embed).not.toHaveBeenCalled();
    });

    it("keeps the record when embedding fails (logged, not thrown)", async () => {
      const { pool } = fakePool(created);
      embed.mockRejectedValue(new Error("openai down"));

      const out = await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis });

      expect(out).toMatchObject({ persisted: true, resumeId: "res-1" });
      expect(console.error).toHaveBeenCalledWith(
        "[records] resume embedding failed",
        "res-1",
        expect.any(Error),
      );
    });
  });

  it("honours RETENTION_MONTHS", async () => {
    vi.stubEnv("RETENTION_MONTHS", "6");
    const { pool, calls } = fakePool((call) =>
      call.text.includes("INSERT INTO candidates")
        ? [{ id: "c", created: true }]
        : call.text.includes("INSERT INTO resumes")
          ? [{ id: "r", candidate_id: "c", created: true }]
          : [],
    );

    await persistResume(pool, { fileName: "j.pdf", loaded: fresh, analysis, now: NOW });

    const candidate = calls.find((c) => c.text.includes("INSERT INTO candidates"))!;
    expect(candidate.values[6]).toBe("2027-05-29");
    vi.unstubAllEnvs();
  });
});
