import pLimit from "p-limit";
import { NextResponse } from "next/server";
import { analyzeResume } from "@/lib/analyzeResume";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import type { HrCriteria } from "@/lib/hrCriteria";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { MAX_RESUME_FILES, getScreeningConcurrency } from "@/lib/ingest/limits";
import { readResume } from "@/lib/ingest/readResume";
import { computeRankScore } from "@/lib/rankingScore";
import type { RankedCandidate } from "@/lib/rankResult";

export const runtime = "nodejs";

type Screened =
  | { ok: true; fileName: string; analysis: ResumeAnalysis; rankScore: number }
  | { ok: false; fileName: string; error: string };

/** Never throws: one bad file must not sink the whole batch. */
async function screenFile(
  file: File,
  criteria: HrCriteria,
  model: string | undefined,
): Promise<Screened> {
  try {
    const read = await readResume(file);
    if (!read.ok) {
      return { ok: false, fileName: file.name, error: read.error };
    }
    const analysis = await analyzeResume(read.text, criteria, {
      fileName: file.name,
      model,
    });
    return {
      ok: true,
      fileName: file.name,
      analysis,
      rankScore: computeRankScore(analysis),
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

    const modelField = formData.get("model");
    const requestedModel =
      typeof modelField === "string" ? modelField : undefined;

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

    const limit = pLimit(getScreeningConcurrency());
    const results = await Promise.all(
      files.map((file) => limit(() => screenFile(file, criteria, requestedModel))),
    );

    // Promise.all keeps upload order and sort is stable, so ties rank by upload order.
    const sorted = results
      .filter((r): r is Extract<Screened, { ok: true }> => r.ok)
      .sort((a, b) => b.rankScore - a.rankScore);

    const candidates: RankedCandidate[] = sorted.map((r, i) => ({
      rank: i + 1,
      fileName: r.fileName,
      rankScore: r.rankScore,
      analysis: r.analysis,
    }));

    const failed = results
      .filter((r): r is Extract<Screened, { ok: false }> => !r.ok)
      .map((r) => ({ fileName: r.fileName, error: r.error }));

    return NextResponse.json({ criteria, candidates, failed });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "An unexpected error occurred";

    if (
      message.includes("OPENAI_API_KEY") ||
      message.includes("not configured")
    ) {
      return NextResponse.json(
        { error: "Resume analysis is not configured on the server." },
        { status: 500 },
      );
    }

    console.error("[rank]", err);
    return NextResponse.json(
      { error: "Something went wrong while ranking resumes." },
      { status: 500 },
    );
  }
}
