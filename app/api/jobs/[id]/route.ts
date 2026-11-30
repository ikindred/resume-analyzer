import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { deleteJob, getJobDetail, updateJob } from "@/lib/records/jobs";
import { patchJobSchema } from "@/lib/schemas/jobs";
import { isUuid } from "@/lib/screening/runForm";

export const runtime = "nodejs";

interface Context {
  params: { id: string };
}

const notFound = () => NextResponse.json({ error: "Job not found." }, { status: 404 });

/** One job with its CURRENT-version requirements (the editor loads this when you click Edit). */
export async function GET(_request: Request, { params }: Context) {
  if (!isUuid(params.id)) return notFound();
  try {
    const job = await getJobDetail(getPool(), params.id);
    if (!job) return notFound();
    return NextResponse.json({ job }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[jobs][get-one]", err);
    return NextResponse.json({ error: "Failed to load the job." }, { status: 500 });
  }
}

/**
 * Edits title, JD, location, status and, optionally, the requirements. A changed requirement list
 * bumps `requirements_version` (old rows are kept, existing scores become stale); an identical one
 * changes nothing. Setting a status on an archived job restores it.
 */
export async function PATCH(request: Request, { params }: Context) {
  if (!isUuid(params.id)) return notFound();
  const parsed = patchJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid job." },
      { status: 400 },
    );
  }

  try {
    const { title, jobDescription, location, status, criteria, requirements } = parsed.data;
    const result = await updateJob(getPool(), params.id, {
      title,
      jobDescription,
      location,
      status,
      criteria: criteria === undefined ? undefined : parseHrCriteriaJson(JSON.stringify(criteria)),
      requirements: requirements?.map((r) => ({
        kind: r.kind,
        label: r.label,
        weight: r.weight,
        minValue: r.minValue ?? null,
      })),
    });
    if (!result.ok) return notFound();
    return NextResponse.json({
      requirementsVersion: result.requirementsVersion,
      bumped: result.bumped,
      embedded: result.embedded,
    });
  } catch (err) {
    console.error("[jobs][patch]", err);
    return NextResponse.json({ error: "Failed to save the job." }, { status: 500 });
  }
}

/** Archives a job that has applicants, hard-deletes one that has none. Both write `deletion_log`. */
export async function DELETE(_request: Request, { params }: Context) {
  if (!isUuid(params.id)) return notFound();
  try {
    const result = await deleteJob(getPool(), params.id);
    if (!result.ok) return notFound();
    return NextResponse.json({ action: result.action });
  } catch (err) {
    console.error("[jobs][delete]", err);
    return NextResponse.json({ error: "Failed to delete the job." }, { status: 500 });
  }
}
