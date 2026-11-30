import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { createJob, listJobs, type JobStatus } from "@/lib/records/jobs";
import { createJobSchema } from "@/lib/schemas/jobs";

export const runtime = "nodejs";

const STATUSES: ReadonlyArray<JobStatus> = ["open", "closed", "archived"];

/** Jobs with requirement, applicant and stale counts. `?status=open|closed|archived` filters. */
export async function GET(request: Request) {
  const status = new URL(request.url).searchParams.get("status");
  if (status !== null && !STATUSES.includes(status as JobStatus)) {
    return NextResponse.json({ error: "status must be open, closed or archived." }, { status: 400 });
  }

  try {
    const jobs = await listJobs(getPool());
    const items = status === null ? jobs : jobs.filter((job) => job.status === status);
    return NextResponse.json({ items }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[jobs][get]", err);
    return NextResponse.json({ error: "Failed to load jobs." }, { status: 500 });
  }
}

/**
 * Creates a job (Jobs module): title, JD text, location, status, the extracted criteria (kept for
 * the facts gates) and the recruiter's edited requirement rows. Requirements start at version 1.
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
    const { title, jobDescription, location, status, criteria, requirements } = parsed.data;
    const job = await createJob(getPool(), {
      title,
      jobDescription,
      location,
      status,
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
