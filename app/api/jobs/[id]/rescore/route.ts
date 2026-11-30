import { NextResponse } from "next/server";
import { z } from "zod";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { getPool } from "@/lib/db";
import { startRescoreRun } from "@/lib/screening/rescore";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

const bodySchema = z.object({ provider: z.string().optional(), model: z.string().optional() });

/**
 * Re-scores the applications scored on an older requirements version: judge + summary only, against
 * the current requirements (no extraction, no resume embeddings). Returns 202 { runId, total };
 * poll GET /api/runs/:id. Without a body the Settings defaults pick the model.
 */
export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) return NextResponse.json({ error: "Job not found." }, { status: 404 });

  const text = await request.text();
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  try {
    const result = await startRescoreRun(getPool(), params.id, parsed.data);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(
      { runId: result.runId, jobId: result.jobId, total: result.total },
      { status: 202 },
    );
  } catch (err) {
    const mapped = llmErrorResponse(err, "Resume screening is not configured on the server.");
    if (mapped) return mapped;

    console.error("[jobs][rescore]", err);
    return NextResponse.json({ error: "Something went wrong while starting the re-score." }, { status: 500 });
  }
}
