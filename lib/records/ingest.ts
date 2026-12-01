import type { Pool } from "pg";
import type { ResumeBodyFacts } from "@/lib/analyzeResume";
import { getPool } from "@/lib/db";
import { MAX_RESUME_BYTES } from "@/lib/ingest/limits";
import { readResume } from "@/lib/ingest/readResume";
import { embedResume } from "@/lib/rag/embedResume";
import { extendCandidateRetention, upsertCandidate } from "@/lib/records/candidates";
import { withTransaction, type Queryable } from "@/lib/records/db";
import { sha256Hex } from "@/lib/records/identity";
import { findResumeBySha, createResume, type ResumeRow } from "@/lib/records/resumes";
import { getRetentionMonths, retainUntil } from "@/lib/records/retention";
import type { RecordInfo } from "@/lib/rankResult";
import type { ResumeFileKind } from "@/lib/resumeFileFormats";
import { getResumeFileKind } from "@/lib/resumeFileFormats";
import { computeFacts } from "@/lib/scoring/facts";
import { loadEffectiveEnv } from "@/lib/settings/settings";

export type LoadedResume =
  | { ok: false; status: 400 | 413; error: string }
  | {
      ok: true;
      kind: ResumeFileKind;
      sha256: string;
      text: string;
      ocr: boolean;
      /** Original bytes; null when the resume came from the cache (nothing left to OCR or read). */
      buffer: Buffer | null;
      /** The stored resume when this exact file was uploaded before. */
      cached: ResumeRow | null;
    };

/** Null when DATABASE_URL is missing: screening still works, records are reported as not persisted. */
export function getRecordsPool(): Pool | null {
  try {
    return getPool();
  } catch (err) {
    console.error("[records] database unavailable", err);
    return null;
  }
}

/**
 * Upload → text, with a sha256 lookup first: a file seen before is never re-read, OCR'd or
 * re-extracted. A failed lookup is logged and treated as a miss (the upload still screens).
 */
export async function loadOrReadResume(
  file: File,
  pool: Queryable | null,
): Promise<LoadedResume> {
  const kind = getResumeFileKind(file);
  if (!kind || file.size > MAX_RESUME_BYTES) {
    // Let readResume produce the canonical 400/413 message.
    const rejected = await readResume(file);
    if (rejected.ok) {
      throw new Error("readResume accepted a file that failed the type/size guard");
    }
    return rejected;
  }

  const sha256 = sha256Hex(Buffer.from(await file.arrayBuffer()));

  if (pool) {
    try {
      const cached = await findResumeBySha(pool, sha256);
      if (cached) {
        return {
          ok: true,
          kind,
          sha256,
          text: cached.rawText,
          ocr: cached.ocr,
          buffer: null,
          cached,
        };
      }
    } catch (err) {
      console.error("[records] resume lookup failed", err);
    }
  }

  const read = await readResume(file);
  if (!read.ok) return read;
  return {
    ok: true,
    kind: read.kind,
    sha256,
    text: read.text,
    ocr: read.ocr,
    buffer: read.buffer,
    cached: null,
  };
}

const EMPTY_CONTACT = { email: "", phone: "", location: "" } as const;

/** Resume body as stored in `resumes.extracted`: contact lives only on the candidate row. */
export function toStoredBody(analysis: ResumeBodyFacts): Record<string, unknown> {
  const {
    candidateName,
    summary,
    skills,
    skillsSections,
    standaloneProjects,
    experience,
    education,
    certificates,
    trainings,
  } = analysis;
  return {
    candidateName,
    summary,
    skills,
    skillsSections,
    standaloneProjects,
    experience,
    education,
    certificates,
    trainings,
  };
}

/** Stored body → input for `screenResume` (contact is not needed to rate criteria). */
export function fromStoredBody(row: ResumeRow): ResumeBodyFacts {
  return { ...row.extracted, contactInfo: { ...EMPTY_CONTACT } } as unknown as ResumeBodyFacts;
}

/**
 * Embedding is best-effort, like the records write: a failure is logged and leaves
 * `resumes.embedding_model` NULL, which `npm run reindex -- --missing` heals. Never throws.
 */
async function indexResume(pool: Pool, resumeId: string): Promise<void> {
  try {
    await embedResume(pool, resumeId);
  } catch (err) {
    console.error("[records] resume embedding failed", resumeId, err);
  }
}

export interface PersistResumeInput {
  fileName: string;
  loaded: Extract<LoadedResume, { ok: true }>;
  /** Extracted body, contact included (never the redacted client copy); a full analysis also fits. */
  analysis: ResumeBodyFacts;
  now?: Date;
}

/**
 * Stores candidate + resume for a consented upload, in one transaction. Never throws: a records
 * failure must not discard a finished screening, so it is logged and returned as `persisted:false`.
 * Application rows are created later, when a job is linked (POST /api/candidates).
 */
export async function persistResume(
  pool: Pool | null,
  input: PersistResumeInput,
): Promise<RecordInfo> {
  if (!pool) return { persisted: false, error: "Database is not configured." };

  const now = input.now ?? new Date();
  const retain = retainUntil(now, getRetentionMonths(await loadEffectiveEnv(pool)));
  const { loaded, analysis } = input;

  try {
    const record = await withTransaction(pool, async (db) => {
      if (loaded.cached) {
        await extendCandidateRetention(db, loaded.cached.candidateId, now, retain);
        return {
          persisted: true as const,
          candidateId: loaded.cached.candidateId,
          resumeId: loaded.cached.id,
          deduped: true,
        };
      }

      const candidate = await upsertCandidate(db, {
        fullName: analysis.candidateName ?? "",
        email: analysis.contactInfo?.email ?? "",
        phone: analysis.contactInfo?.phone ?? "",
        location: analysis.contactInfo?.location ?? "",
        consentAt: now,
        retainUntil: retain,
      });
      const facts = computeFacts(analysis.experience ?? [], { now });
      if (facts.totalYears === null && (analysis.experience?.length ?? 0) > 0) {
        // Durations only (no personal data): shows which date text the parser could not read.
        console.warn(
          "[records] years of experience not computed; durations:",
          JSON.stringify((analysis.experience ?? []).map((e) => e.duration)),
        );
      }
      const resume = await createResume(db, {
        candidateId: candidate.id,
        fileName: input.fileName,
        fileSha256: loaded.sha256,
        rawText: loaded.text,
        ocr: loaded.ocr,
        extracted: toStoredBody(analysis),
        facts,
      });
      return {
        persisted: true as const,
        candidateId: resume.candidateId,
        resumeId: resume.id,
        deduped: !resume.created,
      };
    });
    // Only the upload that created the row embeds it (one winner per sha256), after COMMIT.
    if (!record.deduped) await indexResume(pool, record.resumeId);
    return record;
  } catch (err) {
    console.error("[records] persist failed", input.fileName, err);
    return { persisted: false, error: "Could not save applicant record." };
  }
}
