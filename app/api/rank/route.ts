import pLimit from "p-limit";
import { NextResponse } from "next/server";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { analyzeResume, screenResume } from "@/lib/screening/analyzeResumeText";
import { applyVisionName } from "@/lib/screening/visionName";
import type { HrCriteria } from "@/lib/hrCriteria";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { MAX_RESUME_FILES, getScreeningConcurrency } from "@/lib/ingest/limits";
import {
  fromStoredBody,
  getRecordsPool,
  loadOrReadResume,
  persistResume,
} from "@/lib/records/ingest";
import { redactContactForClient } from "@/lib/records/mask";
import { computeRankScore } from "@/lib/rankingScore";
import type { RankedCandidate, RecordInfo } from "@/lib/rankResult";
import type { Pool } from "pg";

export const runtime = "nodejs";

type Screened =
  | {
      ok: true;
      fileName: string;
      analysis: ResumeAnalysis;
      rankScore: number;
      record: RecordInfo;
    }
  | { ok: false; fileName: string; error: string };

/** Never throws: one bad file must not sink the whole batch. */
async function screenFile(
  file: File,
  criteria: HrCriteria,
  selection: SelectionInput,
  pool: Pool | null,
): Promise<Screened> {
  try {
    const loaded = await loadOrReadResume(file, pool);
    if (!loaded.ok) {
      return { ok: false, fileName: file.name, error: loaded.error };
    }
    const options = { fileName: file.name, ...selection };
    // A resume stored from an earlier upload skips text extraction, OCR and the extract call.
    const screened = loaded.cached
      ? await screenResume(fromStoredBody(loaded.cached), loaded.text, criteria, options)
      : await analyzeResume(loaded.text, criteria, options);
    const analysis = await applyVisionName(loaded, screened);
    const record = await persistResume(pool, { fileName: file.name, loaded, analysis });
    return {
      ok: true,
      fileName: file.name,
      analysis,
      rankScore: computeRankScore(analysis),
      record,
    };
  } catch (e) {
    console.error("[rank] file failed", file.name, e);
    return {
      ok: false,
      fileName: file.name,
      error: e instanceof Error ? e.message : "Analysis failed for this file.",
    };
  }
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const criteria: HrCriteria = parseHrCriteriaJson(
      typeof formData.get("criteria") === "string"
        ? (formData.get("criteria") as string)
        : null,
    );

    const providerField = formData.get("provider");
    const modelField = formData.get("model");
    const requested: SelectionInput = {
      provider: typeof providerField === "string" ? providerField : undefined,
      model: typeof modelField === "string" ? modelField : undefined,
    };
    // Reject a bad provider/model (400) once, before any file is read.
    resolveSelection(requested, "extract");

    // RA 10173: applicant data is stored, so the recruiter must confirm consent first.
    if (formData.get("consent") !== "true") {
      return NextResponse.json(
        { error: "Confirm that applicants agreed to data processing before uploading." },
        { status: 400 },
      );
    }

    const files = formData.getAll("files").filter((f): f is File => f instanceof File);

    if (files.length === 0) {
      return NextResponse.json(
        { error: "Upload at least one resume using the 'files' field." },
        { status: 400 },
      );
    }

    if (files.length > MAX_RESUME_FILES) {
      return NextResponse.json(
        { error: `You can upload at most ${MAX_RESUME_FILES} resumes at once.` },
        { status: 400 },
      );
    }

    const pool = getRecordsPool();
    const limit = pLimit(getScreeningConcurrency());
    const results = await Promise.all(
      files.map((file) => limit(() => screenFile(file, criteria, requested, pool))),
    );

    // Promise.all keeps upload order and sort is stable, so ties rank by upload order.
    const sorted = results
      .filter((r): r is Extract<Screened, { ok: true }> => r.ok)
      .sort((a, b) => b.rankScore - a.rankScore);

    const candidates: RankedCandidate[] = sorted.map((r, i) => ({
      rank: i + 1,
      fileName: r.fileName,
      rankScore: r.rankScore,
      analysis: redactContactForClient(r.analysis),
      record: r.record,
    }));

    const failed = results
      .filter((r): r is Extract<Screened, { ok: false }> => !r.ok)
      .map((r) => ({ fileName: r.fileName, error: r.error }));

    return NextResponse.json({ criteria, candidates, failed });
  } catch (err) {
    const mapped = llmErrorResponse(
      err,
      "Resume analysis is not configured on the server.",
    );
    if (mapped) return mapped;

    console.error("[rank]", err);
    return NextResponse.json(
      { error: "Something went wrong while ranking resumes." },
      { status: 500 },
    );
  }
}
