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
import { isProviderId, type ModelSelection } from "@/lib/llm/providers";
import { screenJobSchema } from "@/lib/queue/jobs";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { embedResume } from "@/lib/rag/embedResume";
import { retrieveEvidence } from "@/lib/rag/retrieve";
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
import { extractResumeBody } from "@/lib/screening/analyzeResumeText";
import { judgeRequirement, judgeYoe, type Judgement } from "@/lib/screening/judge";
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
    gates,
  };
}

/** One limiter per process: every judge/summary call of every file shares SCREENING_CONCURRENCY. */
let modelLimit: LimitFunction | null = null;
function limitModelCalls<T>(task: () => Promise<T>): Promise<T> {
  if (!modelLimit) modelLimit = pLimit(getScreeningConcurrency());
  return modelLimit(task);
}

async function loadRequirements(pool: Pool, jobId: string) {
  const reqs = await pool.query<{
    id: string;
    label: string;
    kind: string;
    weight: number;
    min_value: number | null;
  }>(
    `SELECT id, label, kind, weight, min_value
       FROM job_requirements WHERE job_description_id = $1 ORDER BY ordinal`,
    [jobId],
  );
  const job = await pool.query<{ criteria: unknown }>(
    "SELECT criteria FROM job_descriptions WHERE id = $1",
    [jobId],
  );
  const requirements: Requirement[] = reqs.rows.map((r) => ({
    id: r.id,
    label: r.label,
    kind: r.kind,
    weight: r.weight,
    minValue: r.min_value,
  }));
  return { requirements, criteria: parseHrCriteriaJson(JSON.stringify(job.rows[0]?.criteria ?? null)) };
}

interface JudgeContext {
  pool: Pool;
  resumeId: string;
  facts: Partial<ResumeFacts> | null;
  selection: ModelSelection;
  runId: string;
  applicationId: string;
}

function judgeOne(ctx: JudgeContext, requirement: Requirement): Promise<Judged> {
  return limitModelCalls(async () => {
    if (requirement.kind === "yoe") {
      const years = typeof ctx.facts?.totalYears === "number" ? ctx.facts.totalYears : null;
      return { requirement, judgement: judgeYoe(years, requirement.minValue), tags: [] };
    }
    const chunks = await retrieveEvidence(ctx.pool, {
      resumeId: ctx.resumeId,
      requirementId: requirement.id,
      label: requirement.label,
    });
    const judgement = await judgeRequirement({
      requirement: { ...requirement },
      chunks,
      selection: ctx.selection,
      runId: ctx.runId,
      applicationId: ctx.applicationId,
    });
    const tagById = new Map(chunks.map((c) => [c.id, c.tag] as const));
    const tags = judgement.evidenceChunkIds.flatMap((id) => {
      const tag = tagById.get(id);
      return tag ? [tag] : [];
    });
    return { requirement, judgement, tags };
  });
}

export async function screenRunFile(pool: Pool, runFileId: string): Promise<ScreenOutcome> {
  const job = await getRunFileJob(pool, runFileId);
  if (!job || job.status !== "queued") return { status: "skipped" };
  await markRunRunning(pool, job.runId);

  const fail = async (error: string): Promise<ScreenOutcome> => {
    await failRunFile(pool, runFileId, error);
    return { status: "failed", error };
  };

  if (!job.content || !job.jobDescriptionId) {
    return fail("The uploaded file or its job is no longer available.");
  }
  if (!isProviderId(job.provider)) return fail("The run uses an unsupported provider.");
  const selection: ModelSelection = { provider: job.provider, model: job.judgeModel };

  const { requirements, criteria } = await loadRequirements(pool, job.jobDescriptionId);
  if (requirements.length === 0) return fail("This job has no requirements to screen against.");

  const loaded = await loadOrReadResume(new File([new Uint8Array(job.content)], job.fileName), pool);
  if (!loaded.ok) return fail(loaded.error);

  const body = loaded.cached
    ? fromStoredBody(loaded.cached)
    : await extractResumeBody(loaded.text, {
        fileName: job.fileName,
        provider: job.provider,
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
  await embedJobRequirements(pool, job.jobDescriptionId);

  const stored = await pool.query<{ facts: Partial<ResumeFacts> | null }>(
    "SELECT facts FROM resumes WHERE id = $1",
    [record.resumeId],
  );
  const facts = stored.rows[0]?.facts ?? null;

  const application = await ensureApplication(pool, {
    candidateId: record.candidateId,
    jobDescriptionId: job.jobDescriptionId,
    resumeId: record.resumeId,
    runId: job.runId,
  });

  const ctx: JudgeContext = {
    pool,
    resumeId: record.resumeId,
    facts,
    selection,
    runId: job.runId,
    applicationId: application.id,
  };
  const judged = await Promise.all(requirements.map((r) => judgeOne(ctx, r)));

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
    candidateId: record.candidateId,
    resumeId: record.resumeId,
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
