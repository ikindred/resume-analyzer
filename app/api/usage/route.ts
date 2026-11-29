import { NextResponse } from "next/server";
import { getUsageReport } from "@/lib/llm/usageReport";
import { usageQuerySchema } from "@/lib/schemas/usageQuery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/usage?runId=&from=&to= → totals by operation, model and month. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const parsed = usageQuerySchema.safeParse({
    runId: params.get("runId") || undefined,
    from: params.get("from") || undefined,
    to: params.get("to") || undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid query.",
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
      { status: 400 },
    );
  }

  try {
    return NextResponse.json(await getUsageReport(parsed.data));
  } catch (err) {
    console.error("[usage]", err);
    return NextResponse.json(
      { error: "Could not load usage." },
      { status: 500 },
    );
  }
}
