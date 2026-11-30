import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { getPool } from "@/lib/db";
import { resolveSelection } from "@/lib/llm/selection";
import { getApplicationDetail } from "@/lib/records/applicationDetail";
import { withTransaction } from "@/lib/records/db";
import { listInterviewQuestions, replaceInterviewQuestions } from "@/lib/records/interviewQuestions";
import { buildCriterionViews } from "@/lib/screening/criterionViews";
import { generateGroundedQuestions, pickQuestionCriteria } from "@/lib/screening/questions";
import { isUuid } from "@/lib/screening/runForm";
import { loadEffectiveEnv } from "@/lib/settings/settings";

export const runtime = "nodejs";

interface RouteContext {
  params: { id: string };
}

/** The stored questions of this application (empty until someone generates them). */
export async function GET(_request: Request, { params }: RouteContext) {
  if (!isUuid(params.id)) return NextResponse.json({ error: "Invalid application id." }, { status: 400 });
  try {
    const questions = await listInterviewQuestions(getPool(), params.id);
    return NextResponse.json({ questions }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    console.error("[interview-questions][get]", err);
    return NextResponse.json({ error: "Could not load the questions." }, { status: 500 });
  }
}

/**
 * Generates 6-10 questions grounded in this application's weak or uncertain criteria and stores them,
 * replacing the previous set (Regenerate). Costs one model call (ledger operation `questions`).
 */
export async function POST(request: Request, { params }: RouteContext) {
  if (!isUuid(params.id)) return NextResponse.json({ error: "Invalid application id." }, { status: 400 });

  try {
    const body = (await request.json().catch(() => null)) as { provider?: unknown; model?: unknown } | null;
    const pool = getPool();

    const detail = await getApplicationDetail(pool, params.id);
    if (!detail) return NextResponse.json({ error: "Application not found or not screened yet." }, { status: 404 });

    const views = buildCriterionViews(detail.requirements, detail.item.criteria ?? [], detail.chunks);
    if (views.length === 0) {
      return NextResponse.json({ error: "This application has no criterion scores to ask about." }, { status: 409 });
    }

    const selection = resolveSelection(
      { provider: body?.provider, model: body?.model },
      "judge",
      await loadEffectiveEnv(pool),
    );
    const picked = pickQuestionCriteria(views);
    const generated = await generateGroundedQuestions({
      criteria: picked.criteria,
      fallback: picked.fallback,
      jobTitle: detail.job.title,
      selection,
      applicationId: params.id,
    });

    await withTransaction(pool, (db) => replaceInterviewQuestions(db, params.id, generated));
    const questions = await listInterviewQuestions(pool, params.id);
    return NextResponse.json({ questions });
  } catch (err) {
    const mapped = llmErrorResponse(err, "Interview questions are not configured on the server.");
    if (mapped) return mapped;

    console.error("[interview-questions][post]", err);
    return NextResponse.json({ error: "Something went wrong while generating questions." }, { status: 500 });
  }
}
