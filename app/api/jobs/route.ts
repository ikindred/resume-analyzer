import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { createJob } from "@/lib/records/jobs";
import { createJobSchema } from "@/lib/schemas/jobs";

export const runtime = "nodejs";

/**
 * Creates a job from the New screening form: title, JD text, the extracted criteria (kept for the
 * facts gates) and the recruiter's edited requirement rows (kind, label, weight).
 * The screening itself is a separate `POST /api/runs` with the returned `jobId`.
 */
export async function POST(request: Request) {
  const parsed = createJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid job." },
      { status: 400 },
    );
  }

  try {
    const { title, jobDescription, criteria, requirements } = parsed.data;
    const job = await createJob(getPool(), {
      title,
      jobDescription,
      criteria: parseHrCriteriaJson(JSON.stringify(criteria ?? null)),
      requirements: requirements.map((r) => ({
        kind: r.kind,
        label: r.label,
        weight: r.weight,
        minValue: r.minValue ?? null,
      })),
    });
    return NextResponse.json({ jobId: job.id, embedded: job.embedded }, { status: 201 });
  } catch (err) {
    console.error("[jobs][post]", err);
    return NextResponse.json({ error: "Failed to save the job." }, { status: 500 });
  }
}
