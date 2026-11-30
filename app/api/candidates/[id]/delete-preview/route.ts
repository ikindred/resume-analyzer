import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getDeletePreview } from "@/lib/records/deletion";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

/** What deleting this candidate would remove: name, resumes, application count and job titles. */
export async function GET(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: "Invalid candidate id." }, { status: 400 });
  }

  try {
    const preview = await getDeletePreview(getPool(), params.id);
    if (!preview) return NextResponse.json({ error: "Candidate not found." }, { status: 404 });
    return NextResponse.json({ preview }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[candidates][delete-preview]", err);
    return NextResponse.json({ error: "Failed to load the delete preview." }, { status: 500 });
  }
}
