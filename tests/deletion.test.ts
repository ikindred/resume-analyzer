import { describe, expect, it } from "vitest";
import { deleteCandidate, deleteResume, getDeletePreview } from "@/lib/records/deletion";
import { fakeDb, fakePool, type RowHandler } from "./helpers/fakeDb";

const CAND = "11111111-1111-4111-8111-111111111111";
const RES = "22222222-2222-4222-8222-222222222222";

const COUNTS = { resumes: 2, chunks: 14, applications: 3, scores: 21, questions: 6 };

const candidateHandler: RowHandler = (call) =>
  call.text.includes("array_agg(file_sha256)") ? [{ ...COUNTS, hashes: ["sha-a", "legacy:abc"] }] : [];

const resumeHandler: RowHandler = (call) =>
  call.text.includes("FROM resumes r WHERE r.id")
    ? [{ resumes: 1, chunks: 7, applications: 1, scores: 7, questions: 2, file_sha256: "sha-a" }]
    : [];

const idx = (texts: string[], needle: string): number => texts.findIndex((t) => t.includes(needle));

describe("deleteCandidate", () => {
  it("runs in one transaction: counts, clean-up, then the delete that cascades", async () => {
    const { pool, calls, statements } = fakePool(candidateHandler);

    const result = await deleteCandidate(pool, CAND);

    expect(result).toEqual({ ok: true, counts: COUNTS });
    const texts = calls.map((c) => c.text);
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");
    expect(idx(texts, "array_agg(file_sha256)")).toBeLessThan(idx(texts, "UPDATE llm_usage"));
    expect(idx(texts, "UPDATE llm_usage")).toBeLessThan(idx(texts, "DELETE FROM candidates"));
    expect(texts.filter((t) => t.includes("DELETE FROM candidates"))).toHaveLength(1);
  });

  it("keeps billing rows but unlinks them, and removes run files and the v1 copies explicitly", async () => {
    const { pool, calls } = fakePool(candidateHandler);
    await deleteCandidate(pool, CAND);

    const cleanUp = calls.find((c) => c.text.includes("UPDATE llm_usage"))!;
    expect(cleanUp.text).toContain("SET application_id = NULL");
    expect(cleanUp.text).not.toContain("DELETE FROM llm_usage");
    expect(cleanUp.text).toContain("DELETE FROM run_files");
    expect(cleanUp.text).toContain("DELETE FROM saved_candidates");
    expect(cleanUp.text).toContain("LIKE 'legacy:%'");
    // Everything is scoped to this candidate.
    expect(cleanUp.text).toContain("candidate_id = $1");
    expect(cleanUp.values).toEqual([CAND]);
  });

  it("writes one log row with ids, hashes and counts, and no personal data", async () => {
    const { pool, calls } = fakePool(candidateHandler);
    await deleteCandidate(pool, CAND);

    const log = calls.find((c) => c.text.includes("INSERT INTO deletion_log"))!;
    expect(log.text).toContain("'candidate', id, 'deleted', 'recruiter_request'");
    expect(log.values).toHaveLength(2);
    expect(log.values[0]).toBe(CAND);
    expect(JSON.parse(log.values[1] as string)).toEqual({ ...COUNTS, fileHashes: ["sha-a", "legacy:abc"] });
    // The gather query never selects a name, email or text, so none can reach the log.
    const gather = calls.find((c) => c.text.includes("array_agg(file_sha256)"))!;
    expect(gather.text).not.toMatch(/full_name|email|raw_text|phone/);
  });

  it("reports an unknown candidate and writes nothing", async () => {
    const { pool, calls } = fakePool(() => []);

    expect(await deleteCandidate(pool, CAND)).toEqual({ ok: false, reason: "not_found" });
    expect(calls.some((c) => /DELETE|UPDATE|INSERT/.test(c.text))).toBe(false);
  });

  it("rolls everything back when a statement fails", async () => {
    const { pool, statements } = fakePool((call, i) => {
      if (call.text.includes("DELETE FROM candidates")) throw new Error("deadlock detected");
      return candidateHandler(call, i);
    });

    await expect(deleteCandidate(pool, CAND)).rejects.toThrow("deadlock detected");
    expect(statements()).toContain("ROLLBACK");
    expect(statements()).not.toContain("COMMIT");
  });
});

describe("deleteResume", () => {
  it("removes the applications scored from the resume and the resume, never the candidate", async () => {
    const { pool, calls, statements } = fakePool(resumeHandler);

    const result = await deleteResume(pool, RES);

    expect(result).toEqual({ ok: true, counts: { resumes: 1, chunks: 7, applications: 1, scores: 7, questions: 2 } });
    const texts = calls.map((c) => c.text);
    expect(idx(texts, "UPDATE llm_usage")).toBeLessThan(idx(texts, "DELETE FROM applications WHERE resume_id"));
    expect(idx(texts, "DELETE FROM applications WHERE resume_id")).toBeLessThan(idx(texts, "DELETE FROM resumes"));
    expect(texts.some((t) => t.includes("DELETE FROM candidates"))).toBe(false);
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");
  });

  it("scopes the clean-up to that resume and its applications", async () => {
    const { pool, calls } = fakePool(resumeHandler);
    await deleteResume(pool, RES);

    const cleanUp = calls.find((c) => c.text.includes("UPDATE llm_usage"))!;
    expect(cleanUp.text).toContain("resume_id = $1");
    expect(cleanUp.text).toContain("WHERE id = $1");
    expect(cleanUp.text).toContain("DELETE FROM run_files");
    expect(cleanUp.values).toEqual([RES]);
  });

  it("logs the file hash only, so a re-upload of the same file is processed as new", async () => {
    const { pool, calls } = fakePool(resumeHandler);
    await deleteResume(pool, RES);

    const log = calls.find((c) => c.text.includes("INSERT INTO deletion_log"))!;
    expect(log.text).toContain("'resume', id, 'deleted', $2, 'wrong_resume'");
    expect(log.values[0]).toBe(RES);
    expect(log.values[1]).toBe("sha-a");
    expect(JSON.parse(log.values[2] as string)).toEqual({ resumes: 1, chunks: 7, applications: 1, scores: 7, questions: 2 });
    // The resume row (and with it the unique file hash) is deleted in the same statement as the log.
    expect(log.text).toContain("DELETE FROM resumes WHERE id = $1");
  });

  it("reports an unknown resume and writes nothing", async () => {
    const { pool, calls } = fakePool(() => []);
    expect(await deleteResume(pool, RES)).toEqual({ ok: false, reason: "not_found" });
    expect(calls.some((c) => /DELETE|UPDATE|INSERT/.test(c.text))).toBe(false);
  });
});

describe("getDeletePreview", () => {
  it("returns the name, resumes, application count and job titles in one query", async () => {
    const { db, calls } = fakeDb(() => [
      {
        full_name: " Jane Doe ",
        resumes: [{ id: RES, fileName: "jane.pdf", uploadedAt: "2026-11-01T00:00:00Z" }],
        applications: 2,
        jobs: ["Senior Dev", null],
      },
    ]);

    expect(await getDeletePreview(db, CAND)).toEqual({
      name: "Jane Doe",
      resumes: [{ id: RES, fileName: "jane.pdf", uploadedAt: "2026-11-01T00:00:00Z" }],
      applications: 2,
      jobs: ["Senior Dev", "Untitled job"],
    });
    expect(calls).toHaveLength(1);
  });

  it("is null for an unknown candidate", async () => {
    expect(await getDeletePreview(fakeDb().db, CAND)).toBeNull();
  });
});
