import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { getPool } from "@/lib/db";
import { readRunForm } from "@/lib/screening/runForm";
import { startRun } from "@/lib/screening/startRun";

export const runtime = "nodejs";

/**
 * Starts a background screening run and returns 202 { runId, jobId, total, rejected } right away.
 * Poll GET /api/runs/:id for progress and GET /api/jobs/:id/shortlist for the ranked result.
 */
export async function POST(request: Request) {
  try {
    const form = readRunForm(await request.formData());
    if (!form.ok) {
      return NextResponse.json({ error: form.error }, { status: form.status });
    }

    const result = await startRun(getPool(), {
      files: form.files,
      selection: form.selection,
      extractModel: form.extractModel,
      jobId: form.jobId,
      criteria: form.criteria,
      title: form.title,
      jobDescription: form.jobDescription,
      includePool: form.includePool,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return NextResponse.json(
      {
        runId: result.runId,
        jobId: result.jobId,
        total: result.total,
        rejected: result.rejected,
        poolAdded: result.poolAdded,
      },
      { status: 202 },
    );
  } catch (err) {
    const mapped = llmErrorResponse(err, "Resume screening is not configured on the server.");
    if (mapped) return mapped;

    console.error("[runs][post]", err);
    return NextResponse.json(
      { error: "Something went wrong while starting the screening." },
      { status: 500 },
    );
  }
}
