/**
 * Starts a screening run: validates the upload, resolves the job and its requirements, stores the
 * files in `run_files`, queues one pg-boss job per file and returns right away. The worker
 * (`npm run worker` -> `lib/screening/runScreening.ts`) does all the slow work.
 */
import type { Pool } from "pg";
import { MAX_RESUME_BYTES, MAX_RESUME_FILES } from "@/lib/ingest/limits";
import { getEmbeddingConfig } from "@/lib/llm/embeddings";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { getBoss } from "@/lib/queue/boss";
import { enqueueScreenFiles } from "@/lib/queue/jobs";
import { withTransaction } from "@/lib/records/db";
import { sha256Hex } from "@/lib/records/identity";
import {
  createRun,
  deleteRun,
  insertPoolRunFiles,
  insertRunFiles,
  type NewRunFile,
} from "@/lib/records/runs";
import { getResumeFileKind } from "@/lib/resumeFileFormats";
import { MAX_POOL_ADD } from "@/lib/schemas/talent";
import { loadEffectiveEnv } from "@/lib/settings/settings";
import { resolvePoolEntries, type PoolEntry } from "@/lib/talent/addToJob";
import { findJobMatches, JobNotIndexedError } from "@/lib/talent/search";

export interface StartRunInput {
  files: File[];
  /** `provider` plus `model` = the judge model. */
  selection: SelectionInput;
  /** Extraction model; the provider's default extract model when omitted. */
  extractModel?: string;
  /** An existing open job; Screen resumes never creates one. */
  jobId: string;
  /** Also screen the top `MAX_POOL_ADD` talent pool matches for the job (reusing their chunks). */
  includePool?: boolean;
}

export interface RejectedFile {
  fileName: string;
  error: string;
}

export type StartRunResult =
  | {
      ok: true;
      runId: string;
      jobId: string;
      total: number;
      rejected: RejectedFile[];
      /** Talent pool candidates added to this run (part of `total`). */
      poolAdded: number;
    }
  | { ok: false; status: 400; error: string };

const NO_REQUIREMENTS =
  "This job has no requirements yet. Add at least one in Jobs before screening.";

function checkFile(file: File): string | null {
  if (!getResumeFileKind(file)) {
    return "Invalid file type. Upload a PDF or Word document (.docx). Legacy .doc is not supported—save as .docx or PDF and try again.";
  }
  if (file.size > MAX_RESUME_BYTES) return "File is too large. Maximum size is 5MB.";
  return null;
}

type JobResolution =
  | { ok: true; jobId: string; requirementsVersion: number }
  | { ok: false; status: 400; error: string };

/** The job must exist, be open and have requirements of its current version (never created here). */
async function resolveJob(pool: Pool, jobId: string): Promise<JobResolution> {
  const res = await pool.query<{ status: string; requirements_version: number; n: number }>(
    `SELECT j.status, j.requirements_version,
            (SELECT count(*)::int FROM job_requirements r
              WHERE r.job_description_id = j.id AND r.version = j.requirements_version) AS n
       FROM job_descriptions j WHERE j.id = $1`,
    [jobId],
  );
  const job = res.rows[0];
  if (!job) return { ok: false, status: 400, error: "That job does not exist. Pick one from the list." };
  if (job.status !== "open") {
    return {
      ok: false,
      status: 400,
      error: `This job is ${job.status}. Only open jobs can be screened; reopen it in Jobs first.`,
    };
  }
  if (job.n === 0) return { ok: false, status: 400, error: NO_REQUIREMENTS };
  return { ok: true, jobId, requirementsVersion: job.requirements_version };
}

export async function startRun(pool: Pool, input: StartRunInput): Promise<StartRunResult> {
  // A bad provider/model throws LlmSelectionError (400 via llmErrorResponse) before anything is stored.
  const env = await loadEffectiveEnv(pool);
  const judge = resolveSelection(input.selection, "judge", env);
  // Extraction always uses the judge's provider (one API key per run) with its own, usually cheaper, model.
  const extract = resolveSelection(
    { provider: judge.provider, model: input.extractModel },
    "extract",
    env,
  );

  if (input.files.length === 0) {
    return { ok: false, status: 400, error: "Upload at least one resume." };
  }
  if (input.files.length > MAX_RESUME_FILES) {
    return {
      ok: false,
      status: 400,
      error: `You can upload at most ${MAX_RESUME_FILES} resumes at once.`,
    };
  }

  const rejected: RejectedFile[] = [];
  const accepted: File[] = [];
  input.files.forEach((file) => {
    const problem = checkFile(file);
    if (problem) rejected.push({ fileName: file.name, error: problem });
    else accepted.push(file);
  });
  if (accepted.length === 0) {
    return { ok: false, status: 400, error: rejected[0]?.error ?? "No usable resume files." };
  }

  const job = await resolveJob(pool, input.jobId);
  if (!job.ok) return job;

  const poolEntries = input.includePool ? await findPoolEntries(pool, job.jobId) : [];
  if (!Array.isArray(poolEntries)) return poolEntries;

  const stored: NewRunFile[] = await Promise.all(
    accepted.map(async (file) => {
      const content = Buffer.from(await file.arrayBuffer());
      return { fileName: file.name, fileSha256: sha256Hex(content), content };
    }),
  );

  const { runId, fileIds } = await withTransaction(pool, async (db) => {
    const id = await createRun(db, {
      jobDescriptionId: job.jobId,
      provider: judge.provider,
      extractModel: extract.model,
      judgeModel: judge.model,
      embeddingModel: getEmbeddingConfig().model,
      total: stored.length + poolEntries.length,
      requirementsVersion: job.requirementsVersion,
    });
    const uploaded = await insertRunFiles(db, id, stored);
    const pooled = await insertPoolRunFiles(db, id, poolEntries);
    return { runId: id, fileIds: uploaded.concat(pooled) };
  });

  try {
    await enqueueScreenFiles(await getBoss(), fileIds);
  } catch (err) {
    // Nothing will ever process these files: drop the run (and the stored bytes) instead of leaving it queued.
    await deleteRun(pool, runId).catch((e) => console.error("[runs] cleanup failed", e));
    throw err;
  }

  return {
    ok: true,
    runId,
    jobId: job.jobId,
    total: stored.length + poolEntries.length,
    rejected,
    poolAdded: poolEntries.length,
  };
}

/**
 * The top talent pool matches for the job, as run entries. Their chunks already exist, so this makes
 * no embedding call beyond completing the job's own requirement embeddings.
 */
async function findPoolEntries(
  pool: Pool,
  jobId: string,
): Promise<PoolEntry[] | { ok: false; status: 400; error: string }> {
  try {
    const matches = await findJobMatches(pool, jobId, { limit: MAX_POOL_ADD });
    const { entries } = await resolvePoolEntries(
      pool,
      jobId,
      matches.map((m) => m.candidateId),
    );
    return entries;
  } catch (err) {
    if (err instanceof JobNotIndexedError) return { ok: false, status: 400, error: err.message };
    throw err;
  }
}
