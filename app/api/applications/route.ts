import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { listApplications } from "@/lib/records/applications";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Applications for one job. List endpoints return masked email/phone only. */
export async function GET(request: Request) {
  const jobId = new URL(request.url).searchParams.get("jobId") ?? "";
  if (!UUID_RE.test(jobId)) {
    return NextResponse.json({ error: "Missing or invalid jobId." }, { status: 400 });
  }

  try {
    const items = await listApplications(getPool(), jobId);
    return NextResponse.json({ items });
  } catch (err) {
    console.error("[applications][get]", err);
    return NextResponse.json(
      { error: "Failed to load applications." },
      { status: 500 },
    );
  }
}
