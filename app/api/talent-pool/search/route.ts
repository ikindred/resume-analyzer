import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { getPool } from "@/lib/db";
import { searchRequestSchema } from "@/lib/schemas/talent";
import { JobNotFoundError, JobNotIndexedError, searchPool } from "@/lib/talent/search";

export const runtime = "nodejs";

/**
 * Talent pool search: free text (hybrid vector + keyword, RRF) or match against a job's must-haves.
 * Expired-retention applicants are never returned. 400 for a bad body or unknown job (a 404 would
 * make the browser client think the endpoint does not exist).
 */
export async function POST(request: Request) {
  const parsed = searchRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid search." },
      { status: 400 },
    );
  }

  try {
    const items = await searchPool(getPool(), parsed.data);
    return NextResponse.json({ items }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (err instanceof JobNotFoundError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof JobNotIndexedError) return NextResponse.json({ error: err.message }, { status: 409 });
    const mapped = llmErrorResponse(err, "Talent pool search is not configured on the server.");
    if (mapped) return mapped;

    console.error("[talent-pool][search]", err);
    return NextResponse.json({ error: "Something went wrong while searching." }, { status: 500 });
  }
}
