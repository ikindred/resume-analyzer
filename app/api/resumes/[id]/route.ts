import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { deleteResume } from "@/lib/records/deletion";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

/**
 * Deletes one resume (a wrong CV upload): the file record, its chunks, and the applications scored
 * from it. The candidate stays. One transaction; a `deletion_log` row keeps the file hash only.
 */
export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) {
    return NextResponse.json({ error: "Invalid resume id." }, { status: 400 });
  }

  try {
    const result = await deleteResume(getPool(), params.id);
    if (!result.ok) return NextResponse.json({ error: "Resume not found." }, { status: 404 });
    return NextResponse.json({ deleted: true, counts: result.counts });
  } catch (err) {
    console.error("[resumes][delete]", err);
    return NextResponse.json({ error: "Failed to delete the resume." }, { status: 500 });
  }
}
