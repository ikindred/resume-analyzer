/**
 * Starts a screening run: validates the upload, resolves the job and its requirements, stores the
 * files in `run_files`, queues one pg-boss job per file and returns right away. The worker
 * (`npm run worker` -> `lib/screening/runScreening.ts`) does all the slow work.
 */
import type { Pool } from "pg";
import type { HrCriteria } from "@/lib/hrCriteria";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { MAX_RESUME_BYTES, MAX_RESUME_FILES } from "@/lib/ingest/limits";
import { getEmbeddingConfig } from "@/lib/llm/embeddings";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { getBoss } from "@/lib/queue/boss";
import { enqueueScreenFiles } from "@/lib/queue/jobs";
import { explodeCriteria } from "@/lib/rag/requirements";
import { saveJobRequirements } from "@/lib/rag/jobRequirements";
import { withTransaction } from "@/lib/records/db";
import { sha256Hex } from "@/lib/records/identity";
import { createRun, deleteRun, insertRunFiles, type NewRunFile } from "@/lib/records/runs";
import { getResumeFileKind } from "@/lib/resumeFileFormats";

export interface StartRunInput {
  files: File[];
  selection: SelectionInput;
  jobId?: string;
  criteria?: HrCriteria;
  title?: string;
  jobDescription?: string;
}

export interface RejectedFile {
  fileName: string;
  error: string;
}

export type StartRunResult =
  | { ok: true; runId: string; jobId: string; total: number; rejected: RejectedFile[] }
  | { ok: false; status: 400 | 404; error: string };

const NO_REQUIREMENTS =
  "Add at least one criterion (a skill, years of experience, school or achievement) before screening.";

function checkFile(file: File): string | null {
  if (!getResumeFileKind(file)) {
    return "Invalid file type. Upload a PDF or Word document (.docx). Legacy .doc is not supported—save as .docx or PDF and try again.";
  }
  if (file.size > MAX_RESUME_BYTES) return "File is too large. Maximum size is 5MB.";
  return null;
}

type JobResolution = { ok: true; jobId: string } | { ok: false; status: 400 | 404; error: string };

async function resolveJob(pool: Pool, input: StartRunInput): Promise<JobResolution> {
  if (input.jobId) {
    const job = await pool.query<{ criteria: unknown }>(
      "SELECT criteria FROM job_descriptions WHERE id = $1",
      [input.jobId],
    );
    if (job.rows.length === 0) return { ok: false, status: 404, error: "Job not found." };

    // Jobs saved before Phase 3 (or whose embedding failed) may have no requirement rows yet.
    const count = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM job_requirements WHERE job_description_id = $1",
      [input.jobId],
    );
    if (Number(count.rows[0]?.n ?? 0) === 0) {
      await saveJobRequirements(pool, input.jobId, parseHrCriteriaJson(JSON.stringify(job.rows[0].criteria)));
      const again = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM job_requirements WHERE job_description_id = $1",
        [input.jobId],
      );
      if (Number(again.rows[0]?.n ?? 0) === 0) return { ok: false, status: 400, error: NO_REQUIREMENTS };
    }
    return { ok: true, jobId: input.jobId };
  }

  const criteria = input.criteria;
  if (!criteria || explodeCriteria(criteria).length === 0) {
    return { ok: false, status: 400, error: NO_REQUIREMENTS };
  }
  const saved = await pool.query<{ id: string }>(
    "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ($1, $2, $3) RETURNING id",
    [input.title ?? null, input.jobDescription ?? "", criteria],
  );
  const jobId = saved.rows[0].id;
  await saveJobRequirements(pool, jobId, criteria);
  return { ok: true, jobId };
}

export async function startRun(pool: Pool, input: StartRunInput): Promise<StartRunResult> {
  // A bad provider/model throws LlmSelectionError (400 via llmErrorResponse) before anything is stored.
  const extract = resolveSelection(input.selection, "extract");
  const judge = resolveSelection(input.selection, "judge");
  if (extract.provider !== judge.provider) {
    throw new Error("Extraction and judging must use the same provider.");
  }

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

  const job = await resolveJob(pool, input);
  if (!job.ok) return job;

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
      total: stored.length,
    });
    return { runId: id, fileIds: await insertRunFiles(db, id, stored) };
  });

  try {
    await enqueueScreenFiles(await getBoss(), fileIds);
  } catch (err) {
    // Nothing will ever process these files: drop the run (and the stored bytes) instead of leaving it queued.
    await deleteRun(pool, runId).catch((e) => console.error("[runs] cleanup failed", e));
    throw err;
  }

  return { ok: true, runId, jobId: job.jobId, total: stored.length, rejected };
}
