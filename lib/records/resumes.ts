import type { Queryable } from "@/lib/records/db";
import type { ResumeFacts } from "@/lib/scoring/facts";

export interface ResumeRow {
  id: string;
  candidateId: string;
  fileName: string;
  fileSha256: string;
  rawText: string;
  ocr: boolean;
  legacy: boolean;
  /** Resume body without contactInfo. */
  extracted: Record<string, unknown>;
  facts: ResumeFacts;
}

interface ResumeDbRow {
  id: string;
  candidate_id: string;
  file_name: string;
  file_sha256: string;
  raw_text: string;
  ocr: boolean;
  legacy: boolean;
  extracted: Record<string, unknown>;
  facts: ResumeFacts;
}

export interface NewResume {
  candidateId: string;
  fileName: string;
  fileSha256: string;
  rawText: string;
  ocr: boolean;
  legacy?: boolean;
  extracted: Record<string, unknown>;
  facts: ResumeFacts;
}

/** The same file bytes are never re-read, re-extracted or re-embedded: look up by hash first. */
export async function findResumeBySha(
  db: Queryable,
  fileSha256: string,
): Promise<ResumeRow | null> {
  const res = await db.query<ResumeDbRow>(
    `SELECT id, candidate_id, file_name, file_sha256, raw_text, ocr, legacy, extracted, facts
     FROM resumes WHERE file_sha256 = $1`,
    [fileSha256],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    candidateId: r.candidate_id,
    fileName: r.file_name,
    fileSha256: r.file_sha256,
    rawText: r.raw_text,
    ocr: r.ocr,
    legacy: r.legacy,
    extracted: r.extracted,
    facts: r.facts,
  };
}

/**
 * Insert keyed on `file_sha256`. A concurrent duplicate upload returns the existing row
 * (`created: false`), so two parallel uploads of one file still make one resume.
 */
export async function createResume(
  db: Queryable,
  input: NewResume,
): Promise<{ id: string; candidateId: string; created: boolean }> {
  const res = await db.query<{ id: string; candidate_id: string; created: boolean }>(
    `INSERT INTO resumes
       (candidate_id, file_name, file_sha256, raw_text, ocr, legacy, extracted, facts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (file_sha256) DO UPDATE SET file_name = resumes.file_name
     RETURNING id, candidate_id, (xmax = 0) AS created`,
    [
      input.candidateId,
      input.fileName,
      input.fileSha256,
      input.rawText,
      input.ocr,
      input.legacy ?? false,
      input.extracted,
      input.facts,
    ],
  );
  const row = res.rows[0];
  return { id: row.id, candidateId: row.candidate_id, created: row.created };
}

/** Backfill variant: a row that already exists is left alone and reported as `null`. */
export async function createResumeIfAbsent(
  db: Queryable,
  input: NewResume,
): Promise<string | null> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO resumes
       (candidate_id, file_name, file_sha256, raw_text, ocr, legacy, extracted, facts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (file_sha256) DO NOTHING
     RETURNING id`,
    [
      input.candidateId,
      input.fileName,
      input.fileSha256,
      input.rawText,
      input.ocr,
      input.legacy ?? false,
      input.extracted,
      input.facts,
    ],
  );
  return res.rows[0]?.id ?? null;
}
