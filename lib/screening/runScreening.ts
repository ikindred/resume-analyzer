/**
 * The worker's per-file job (PLAN §1, "SCREENING RUN"): ingest the stored upload, retrieve evidence
 * for every requirement, judge each one (or compute `yoe` in code), rank in code, write the
 * application + criterion scores, then settle the file and advance the run.
 *
 * Throws on a transient failure so pg-boss retries; returns `failed` for a deterministic one (bad
 * file, empty job). `handleScreenJob` marks the file failed once the retries are used up.
 */
import pLimit, { type LimitFunction } from "p-limit";
import type { Pool } from "pg";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { getScreeningConcurrency } from "@/lib/ingest/limits";
import { isProviderId, type ModelSelection, type ProviderId } from "@/lib/llm/providers";
import { screenJobSchema } from "@/lib/queue/jobs";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { embedResume } from "@/lib/rag/embedResume";
import { retrieveEvidence, type RetrievedChunk } from "@/lib/rag/retrieve";
import { ensureApplication, upsertApplication } from "@/lib/records/applications";
import { replaceCriterionScores, type CriterionScoreRow } from "@/lib/records/criterionScores";
import { withTransaction } from "@/lib/records/db";
import { fromStoredBody, loadOrReadResume, persistResume } from "@/lib/records/ingest";
import {
  failRunFile,
  finishRunFile,
  getRunFileJob,
  markRunRunning,
  type RunFileJob,
} from "@/lib/records/runs";
import { evaluateFactsGates, type FactsGateResult } from "@/lib/scoring/factsGates";
import type { ResumeFacts } from "@/lib/scoring/facts";
import { computeRankScore } from "@/lib/scoring/rankScore";
import type { AiFit } from "@/lib/scoring/recommendation";
import { extractResumeBody } from "@/lib/screening/analyzeResumeText";
import { fetchAnchors, isCalibrationOn, type CalibrationAnchor } from "@/lib/screening/calibration";
import {
  JUDGE_BATCH_SIZE,
  judgeRequirement,
  judgeRequirements,
  judgeYoe,
  NO_EVIDENCE,
  type Judgement,
} from "@/lib/screening/judge";
import { summarizeApplication, type ApplicationNarrative } from "@/lib/screening/summarize";
import { applyVisionName } from "@/lib/screening/visionName";

export type ScreenOutcome =
  | { status: "done"; applicationId: string }
  | { status: "failed"; error: string }
  | { status: "skipped" };

interface Requirement {
  id: string;
  label: string;
  kind: string;
  weight: number;
  minValue: number | null;
}

interface Judged {
  requirement: Requirement;
  judgement: Judgement;
  /** Display tags of the cited chunks, for the narrative. */
  tags: string[];
}

/** What is stored in `applications.summary` for a pipeline screening. */
export interface ScreeningSummary {
  version: 2;
  strengths: string[];
  concerns: string[];
  /** The model's overall fit read; only ever holds a candidate back in the report. Null when unknown. */
  fit: AiFit | null;
  gates: FactsGateResult;
}

export function buildScreeningSummary(
  narrative: ApplicationNarrative | null,
  gates: FactsGateResult,
): ScreeningSummary {
  return {
    version: 2,
    strengths: narrative?.strengths ?? [],
    concerns: narrative?.concerns ?? [],
    fit: narrative?.fit ?? null,
    gates,
  };
}

/** One limiter per process: every judge/summary call of every file shares SCREENING_CONCURRENCY. */
let modelLimit: LimitFunction | null = null;
function limitModelCalls<T>(task: () => Promise<T>): Promise<T> {
  if (!modelLimit) modelLimit = pLimit(getScreeningConcurrency());
  return modelLimit(task);
}

/**
 * The requirements of the run's snapshot version (a job edit while the run waits in the queue must
 * not change what it judges); a run without a snapshot uses the job's current version.
 */
async function loadRequirements(pool: Pool, jobId: string, version: number | null) {
  const [reqs, job] = await Promise.all([
    pool.query<{
      id: string;
      label: string;
      kind: string;
      weight: number;
      min_value: number | null;
      version: number;
    }>(
      `SELECT r.id, r.label, r.kind, r.weight, r.min_value, r.version
         FROM job_requirements r
        WHERE r.job_description_id = $1
          AND r.version = COALESCE($2::int, (SELECT requirements_version FROM job_descriptions WHERE id = $1))
        ORDER BY r.ordinal`,
      [jobId, version],
    ),
    pool.query<{ criteria: unknown }>("SELECT criteria FROM job_descriptions WHERE id = $1", [jobId]),
  ]);
  const requirements: Requirement[] = reqs.rows.map((r) => ({
    id: r.id,
    label: r.label,
    kind: r.kind,
    weight: r.weight,
    minValue: r.min_value,
  }));
  return {
    requirements,
    requirementsVersion: reqs.rows[0]?.version ?? version,
    criteria: parseHrCriteriaJson(JSON.stringify(job.rows[0]?.criteria ?? null)),
  };
}

interface JudgeContext {
  pool: Pool;
  resumeId: string;
  facts: Partial<ResumeFacts> | null;
  selection: ModelSelection;
  runId: string;
  applicationId: string;
}

/** Calibration is optional: a failed lookup is logged and the judge runs without anchors. */
async function loadAnchors(ctx: JudgeContext, requirement: Requirement): Promise<CalibrationAnchor[]> {
  try {
    return await fetchAnchors(ctx.pool, { requirementId: requirement.id, applicationId: ctx.applicationId });
  } catch (err) {
    console.error("[screening] calibration anchors failed", requirement.id, err);
    return [];
  }
}

/** Evidence lookups are cheap SQL; this only keeps one file from flooding the connection pool. */
const RETRIEVAL_CONCURRENCY = 8;

const tagsOf = (judgement: Judgement, chunks: ReadonlyArray<RetrievedChunk>): string[] => {
  const tagById = new Map(chunks.map((c) => [c.id, c.tag] as const));
  return judgement.evidenceChunkIds.flatMap((id) => {
    const tag = tagById.get(id);
    return tag ? [tag] : [];
  });
};

interface Gathered {
  requirement: Requirement;
  /** Null for `yoe`: judged in code, nothing to retrieve. */
  chunks: RetrievedChunk[] | null;
}

/**
 * Rates every requirement of one resume. Evidence is retrieved for all of them first, then the
 * rated-by-model ones go to the model in batches (`JUDGE_BATCH_SIZE` per call) instead of one call
 * each, which is what made a resume take ~10 s. Calibration anchors are per requirement, so with
 * `CALIBRATION=on` each requirement is still judged on its own.
 */
async function judgeAll(ctx: JudgeContext, requirements: ReadonlyArray<Requirement>): Promise<Judged[]> {
  const retrieve = pLimit(RETRIEVAL_CONCURRENCY);
  const gathered: Gathered[] = await Promise.all(
    requirements.map((requirement) =>
      retrieve(async () => ({
        requirement,
        chunks:
          requirement.kind === "yoe"
            ? null
            : await retrieveEvidence(ctx.pool, {
                resumeId: ctx.resumeId,
                requirementId: requirement.id,
                label: requirement.label,
              }),
      })),
    ),
  );

  const years = typeof ctx.facts?.totalYears === "number" ? ctx.facts.totalYears : null;
  const base = { selection: ctx.selection, runId: ctx.runId, applicationId: ctx.applicationId };
  const byRequirement = new Map<string, Judged>();

  gathered.forEach(({ requirement, chunks }) => {
    if (chunks === null) {
      byRequirement.set(requirement.id, { requirement, judgement: judgeYoe(years, requirement.minValue), tags: [] });
    } else if (chunks.length === 0) {
      byRequirement.set(requirement.id, { requirement, judgement: NO_EVIDENCE, tags: [] });
    }
  });

  const withEvidence = gathered.flatMap(({ requirement, chunks }) =>
    chunks && chunks.length > 0 ? [{ requirement, chunks }] : [],
  );

  if (isCalibrationOn()) {
    await Promise.all(
      withEvidence.map(({ requirement, chunks }) =>
        limitModelCalls(async () => {
          const anchors = await loadAnchors(ctx, requirement);
          const judgement = await judgeRequirement({ requirement: { ...requirement }, chunks, anchors, ...base });
          byRequirement.set(requirement.id, { requirement, judgement, tags: tagsOf(judgement, chunks) });
        }),
      ),
    );
  } else {
    const batches: Array<typeof withEvidence> = [];
    for (let i = 0; i < withEvidence.length; i += JUDGE_BATCH_SIZE) {
      batches.push(withEvidence.slice(i, i + JUDGE_BATCH_SIZE));
    }
    await Promise.all(
      batches.map((batch) =>
        limitModelCalls(async () => {
          const judgements = await judgeRequirements({
            items: batch.map(({ requirement, chunks }) => ({ requirement: { ...requirement }, chunks })),
            ...base,
          });
          batch.forEach(({ requirement, chunks }, index) => {
            byRequirement.set(requirement.id, { requirement, judgement: judgements[index], tags: tagsOf(judgements[index], chunks) });
          });
        }),
      ),
    );
  }

  return requirements.flatMap((requirement) => {
    const entry = byRequirement.get(requirement.id);
    return entry ? [entry] : [];
  });
}

type Prepared =
  | { ok: true; candidateId: string; resumeId: string; facts: Partial<ResumeFacts> | null }
  | { ok: false; error: string };

/** An uploaded file: read, extract, persist, embed. A transient failure throws so the job retries. */
async function ingestUpload(
  pool: Pool,
  job: RunFileJob,
  content: Buffer,
  jobId: string,
  provider: ProviderId,
): Promise<Prepared> {
  const loaded = await loadOrReadResume(new File([new Uint8Array(content)], job.fileName), pool);
  if (!loaded.ok) return { ok: false, error: loaded.error };

  const body = loaded.cached
    ? fromStoredBody(loaded.cached)
    : await extractResumeBody(loaded.text, {
        fileName: job.fileName,
        provider,
        model: job.extractModel,
        runId: job.runId,
      });
  const record = await persistResume(pool, {
    fileName: job.fileName,
    loaded,
    analysis: await applyVisionName(loaded, body),
  });
  if (!record.persisted) throw new Error(record.error);

  // Both are no-ops when already embedded; a failure throws so the job retries.
  await embedResume(pool, record.resumeId, { ctx: { runId: job.runId } });
  await embedJobRequirements(pool, jobId);

  const stored = await pool.query<{ facts: Partial<ResumeFacts> | null }>(
    "SELECT facts FROM resumes WHERE id = $1",
    [record.resumeId],
  );
  return {
    ok: true,
    candidateId: record.candidateId,
    resumeId: record.resumeId,
    facts: stored.rows[0]?.facts ?? null,
  };
}

/**
 * A talent pool entry: the resume and its chunks already exist, so nothing is read, extracted or
 * embedded here (the job's requirement embeddings were completed when the run was created). Retention
 * is checked again because the run may sit in the queue.
 */
async function loadPoolResume(pool: Pool, resumeId: string): Promise<Prepared> {
  const res = await pool.query<{
    candidate_id: string;
    facts: Partial<ResumeFacts> | null;
    indexed: boolean;
  }>(
    `SELECT r.candidate_id, r.facts, r.embedding_model IS NOT NULL AS indexed
       FROM resumes r JOIN candidates c ON c.id = r.candidate_id
      WHERE r.id = $1 AND (c.retain_until IS NULL OR c.retain_until >= CURRENT_DATE)`,
    [resumeId],
  );
  const row = res.rows[0];
  if (!row) return { ok: false, error: "This applicant's record is no longer available." };
  if (!row.indexed) return { ok: false, error: "This applicant's resume is not indexed yet." };
  return { ok: true, candidateId: row.candidate_id, resumeId, facts: row.facts };
}

export async function screenRunFile(pool: Pool, runFileId: string): Promise<ScreenOutcome> {
  const job = await getRunFileJob(pool, runFileId);
  if (!job || job.status !== "queued") return { status: "skipped" };
  await markRunRunning(pool, job.runId);

  const fail = async (error: string): Promise<ScreenOutcome> => {
    await failRunFile(pool, runFileId, error);
    return { status: "failed", error };
  };

  if (!job.jobDescriptionId || (!job.content && !job.resumeId)) {
    return fail("The uploaded file or its job is no longer available.");
  }
  if (!isProviderId(job.provider)) return fail("The run uses an unsupported provider.");
  const selection: ModelSelection = { provider: job.provider, model: job.judgeModel };

  const { requirements, requirementsVersion, criteria } = await loadRequirements(
    pool,
    job.jobDescriptionId,
    job.requirementsVersion,
  );
  if (requirements.length === 0) return fail("This job has no requirements to screen against.");

  const prepared = job.resumeId
    ? await loadPoolResume(pool, job.resumeId)
    : await ingestUpload(pool, job, job.content as Buffer, job.jobDescriptionId, job.provider);
  if (!prepared.ok) return fail(prepared.error);
  const { candidateId, resumeId, facts } = prepared;

  const application = await ensureApplication(pool, {
    candidateId,
    jobDescriptionId: job.jobDescriptionId,
    resumeId,
    runId: job.runId,
    source: job.resumeId ? "talent_pool" : "upload",
  });

  const ctx: JudgeContext = {
    pool,
    resumeId,
    facts,
    selection,
    runId: job.runId,
    applicationId: application.id,
  };
  const judged = await judgeAll(ctx, requirements);

  const gates = evaluateFactsGates(facts, criteria);
  const rank = computeRankScore(
    judged.map((j) => ({ rating: j.judgement.rating, weight: j.requirement.weight, kind: j.requirement.kind })),
    { factsGateFailed: gates.failed.length > 0 },
  );
  const narrative = await limitModelCalls(() =>
    summarizeApplication({
      criteria: judged.map((j) => ({
        label: j.requirement.label,
        kind: j.requirement.kind,
        rating: j.judgement.rating,
        rationale: j.judgement.rationale,
        tags: j.tags,
      })),
      gated: rank.gated,
      gateReasons: gates.failed,
      selection,
      runId: job.runId,
      applicationId: application.id,
    }),
  );

  return saveResult(pool, job, {
    requirementsVersion,
    candidateId,
    resumeId,
    applicationId: application.id,
    rankScore: rank.score,
    gated: rank.gated,
    summary: buildScreeningSummary(narrative, gates),
    scores: judged.map((j) => ({
      requirementId: j.requirement.id,
      rating: j.judgement.rating,
      confidence: j.judgement.confidence,
      evidenceChunkIds: j.judgement.evidenceChunkIds,
      rationale: j.judgement.rationale,
    })),
  });
}

interface SaveInput {
  /** Version the scores were judged against (stored on the application: older than the job's = stale). */
  requirementsVersion: number | null;
  candidateId: string;
  resumeId: string;
  applicationId: string;
  rankScore: number;
  gated: boolean;
  summary: ScreeningSummary;
  scores: CriterionScoreRow[];
}

/** One transaction: application, criterion scores, file + run counters. A retry cannot double count. */
async function saveResult(pool: Pool, job: RunFileJob, input: SaveInput): Promise<ScreenOutcome> {
  return withTransaction(pool, async (db) => {
    const saved = await upsertApplication(db, {
      candidateId: input.candidateId,
      jobDescriptionId: job.jobDescriptionId as string,
      resumeId: input.resumeId,
      rankScore: input.rankScore,
      gated: input.gated,
      runId: job.runId,
      summary: input.summary,
      requirementsVersion: input.requirementsVersion,
    });
    await replaceCriterionScores(db, saved.id, input.scores);
    await finishRunFile(db, job.id, { status: "done", applicationId: saved.id });
    return { status: "done" as const, applicationId: saved.id };
  });
}

const messageOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : "Screening failed for this file.";

/**
 * pg-boss handler body. A thrown error makes pg-boss retry the job; on the last attempt the file is
 * marked failed instead, so the run still finishes.
 */
export async function handleScreenJob(
  pool: Pool,
  payload: unknown,
  attempt: { retryCount: number; retryLimit: number },
): Promise<void> {
  const { runFileId } = screenJobSchema.parse(payload);
  try {
    await screenRunFile(pool, runFileId);
  } catch (err) {
    console.error("[screening] file failed", runFileId, `attempt ${attempt.retryCount + 1}`, err);
    if (attempt.retryCount < attempt.retryLimit) throw err;
    await failRunFile(pool, runFileId, messageOf(err));
  }
}
