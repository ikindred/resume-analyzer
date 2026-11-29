import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getCandidate } from "@/lib/records/candidates";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Candidate detail: the one place that returns full contact details (list endpoints mask them).
 * The app has no auth yet, so this is PII reachable by anyone who can reach the server.
 */
export async function GET(
  _request: Request,
  { params }: { params: { id: string } },
) {
  if (!UUID_RE.test(params.id)) {
    return NextResponse.json({ error: "Invalid candidate id." }, { status: 400 });
  }

  try {
    const candidate = await getCandidate(getPool(), params.id);
    if (!candidate) {
      return NextResponse.json({ error: "Candidate not found." }, { status: 404 });
    }
    return NextResponse.json({ candidate }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[candidates][get-one]", err);
    return NextResponse.json(
      { error: "Failed to load candidate." },
      { status: 500 },
    );
  }
}
