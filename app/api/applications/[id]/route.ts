import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { updateApplication } from "@/lib/records/applications";
import { patchApplicationSchema } from "@/lib/schemas/applications";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Recruiter decisions: pipeline status and the 1–5 rating. */
export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  if (!UUID_RE.test(params.id)) {
    return NextResponse.json({ error: "Invalid application id." }, { status: 400 });
  }

  const parsed = patchApplicationSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid body." },
      { status: 400 },
    );
  }

  try {
    const updated = await updateApplication(getPool(), params.id, parsed.data);
    if (!updated) {
      return NextResponse.json({ error: "Application not found." }, { status: 404 });
    }
    return NextResponse.json({ application: updated });
  } catch (err) {
    console.error("[applications][patch]", err);
    return NextResponse.json(
      { error: "Failed to update application." },
      { status: 500 },
    );
  }
}
