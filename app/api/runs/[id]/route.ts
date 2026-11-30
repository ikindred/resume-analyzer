import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getRun } from "@/lib/records/runs";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

/** Run status + progress (`completed` + `failed` of `total`), cost so far and per-file outcome. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: "Run not found." }, { status: 404 });
  }
  try {
    const run = await getRun(getPool(), params.id);
    if (!run) return NextResponse.json({ error: "Run not found." }, { status: 404 });
    return NextResponse.json(run, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[runs][get]", err);
    return NextResponse.json({ error: "Failed to load the run." }, { status: 500 });
  }
}
