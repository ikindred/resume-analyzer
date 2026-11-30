import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { getPool } from "@/lib/db";
import { addToJobRequestSchema } from "@/lib/schemas/talent";
import { startPoolRun } from "@/lib/talent/addToJob";

export const runtime = "nodejs";

/**
 * "Add to job & screen": queues a run that judges existing talent pool candidates against a job,
 * reusing their stored chunks (no new ingest or embedding). Poll GET /api/runs/:id for progress.
 */
export async function POST(request: Request) {
  const parsed = addToJobRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 },
    );
  }

  try {
    const { jobId, candidateIds, provider, model } = parsed.data;
    const result = await startPoolRun(getPool(), { jobId, candidateIds, selection: { provider, model } });
    if (!result.ok) {
      return NextResponse.json({ error: result.error, skipped: result.skipped }, { status: result.status });
    }
    return NextResponse.json(
      { runId: result.runId, jobId: result.jobId, total: result.total, skipped: result.skipped },
      { status: 202 },
    );
  } catch (err) {
    const mapped = llmErrorResponse(err, "Resume screening is not configured on the server.");
    if (mapped) return mapped;

    console.error("[talent-pool][add]", err);
    return NextResponse.json({ error: "Something went wrong while starting the screening." }, { status: 500 });
  }
}
