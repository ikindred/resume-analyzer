import type { Pool } from "pg";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import { buildApplicationSummary, upsertApplication } from "@/lib/records/applications";
import type { ApplicationSummary } from "@/lib/records/applications";
import { upsertCandidate, type CandidateInput } from "@/lib/records/candidates";
import { withTransaction } from "@/lib/records/db";
import { createResumeIfAbsent, type NewResume } from "@/lib/records/resumes";
import { getRetentionMonths, retainUntil } from "@/lib/records/retention";
import { computeFacts } from "@/lib/scoring/facts";

export interface LegacyRow {
  id: string;
  job_description_id: string | null;
  file_name: string;
  rank_score: number | null;
  /** v1 `ResumeAnalysis` JSON; older rows may be missing fields. */
  analysis: unknown;
  created_at: Date;
}

export interface LegacyRecords {
  candidate: CandidateInput;
  resume: Omit<NewResume, "candidateId">;
  application: {
    jobDescriptionId: string;
    rankScore: number | null;
    summary: ApplicationSummary;
  } | null;
}

/** v1 fields that belong to the screening, not to the resume body. */
const SCREENING_KEYS = [
  "contactInfo",
  "criteriaRatings",
  "goodThings",
  "badThings",
  "assessment",
  "recommendation",
] as const;

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Pure mapping of one `saved_candidates` row. Contact was redacted in v1, so there is usually
 * nothing to dedupe on: each row becomes its own candidate. No consent was ever recorded
 * (`consentAt: null`), but `retain_until` is set so legacy data still ages out.
 */
export function legacyRowToRecords(row: LegacyRow, now: Date): LegacyRecords {
  const analysis = (
    row.analysis && typeof row.analysis === "object" ? row.analysis : {}
  ) as Partial<ResumeAnalysis> & Record<string, unknown>;
  const contact = (analysis.contactInfo ?? {}) as Record<string, unknown>;

  const extracted = Object.fromEntries(
    Object.entries(analysis).filter(
      ([key]) => !(SCREENING_KEYS as readonly string[]).includes(key),
    ),
  );

  const experience = Array.isArray(analysis.experience)
    ? analysis.experience.map((e) => ({
        company: str((e as { company?: unknown }).company),
        duration: str((e as { duration?: unknown }).duration),
      }))
    : [];

  return {
    candidate: {
      fullName: str(analysis.candidateName),
      email: str(contact.email),
      phone: str(contact.phone),
      location: str(contact.location),
      consentAt: null,
      retainUntil: retainUntil(now, getRetentionMonths()),
    },
    resume: {
      fileName: row.file_name,
      fileSha256: `legacy:${row.id}`,
      rawText: "",
      ocr: false,
      legacy: true,
      extracted,
      facts: computeFacts(experience, { now }),
    },
    application: row.job_description_id
      ? {
          jobDescriptionId: row.job_description_id,
          rankScore: row.rank_score,
          summary: buildApplicationSummary(analysis as ResumeAnalysis),
        }
      : null,
  };
}

export interface BackfillCounts {
  scanned: number;
  candidatesCreated: number;
  resumes: number;
  applications: number;
  skipped: number;
  failed: number;
}

class AlreadyBackfilled extends Error {}

/**
 * `saved_candidates` → candidates / resumes / applications. Idempotent: a row whose
 * `legacy:<id>` resume exists is skipped, and each row runs in its own transaction so one bad
 * row cannot block the rest. `saved_candidates` itself is never modified.
 */
export async function backfillLegacy(
  pool: Pool,
  options: { dryRun?: boolean; now?: Date } = {},
): Promise<BackfillCounts> {
  const now = options.now ?? new Date();
  const counts: BackfillCounts = {
    scanned: 0,
    candidatesCreated: 0,
    resumes: 0,
    applications: 0,
    skipped: 0,
    failed: 0,
  };

  const pending = await pool.query<LegacyRow>(
    `SELECT s.id, s.job_description_id, s.file_name, s.rank_score, s.analysis, s.created_at
     FROM saved_candidates s
     WHERE NOT EXISTS (SELECT 1 FROM resumes r WHERE r.file_sha256 = 'legacy:' || s.id::text)
     ORDER BY s.created_at`,
  );

  for (const row of pending.rows) {
    counts.scanned += 1;
    if (options.dryRun) continue;

    const records = legacyRowToRecords(row, now);
    try {
      const done = await withTransaction(pool, async (db) => {
        const candidate = await upsertCandidate(db, records.candidate);
        const resumeId = await createResumeIfAbsent(db, {
          ...records.resume,
          candidateId: candidate.id,
        });
        if (!resumeId) throw new AlreadyBackfilled();
        const application = records.application
          ? await upsertApplication(db, {
              candidateId: candidate.id,
              jobDescriptionId: records.application.jobDescriptionId,
              resumeId,
              rankScore: records.application.rankScore,
              summary: records.application.summary,
            })
          : null;
        return { candidateCreated: candidate.created, application: Boolean(application) };
      });
      counts.candidatesCreated += done.candidateCreated ? 1 : 0;
      counts.resumes += 1;
      counts.applications += done.application ? 1 : 0;
    } catch (err) {
      if (err instanceof AlreadyBackfilled) {
        counts.skipped += 1;
      } else {
        counts.failed += 1;
        console.error("[backfill] row failed", row.id, err);
      }
    }
  }
  return counts;
}
