import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getShortlist } from "@/lib/records/shortlist";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

/**
 * Ranked applications for a job (non-gated first, then score, must-have average, created_at), plus
 * how many candidates met each requirement. `?runId=` limits it to one run; `?detail=1` adds the
 * per-requirement ratings and the stored resume body. Contact details are always masked.
 */
export async function GET(request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }
  const url = new URL(request.url);
  const runId = url.searchParams.get("runId") ?? undefined;
  if (runId !== undefined && !isUuid(runId)) {
    return NextResponse.json({ error: "runId must be a valid id." }, { status: 400 });
  }

  try {
    const shortlist = await getShortlist(getPool(), params.id, {
      runId,
      detail: url.searchParams.get("detail") === "1",
    });
    return NextResponse.json(
      { jobId: params.id, ...shortlist },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    console.error("[jobs][shortlist]", err);
    return NextResponse.json({ error: "Failed to load the shortlist." }, { status: 500 });
  }
}
