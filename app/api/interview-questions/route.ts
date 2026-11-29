import { NextResponse } from "next/server";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import type { HrCriteria } from "@/lib/hrCriteria";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { generateInterviewQuestions } from "@/lib/interviewQuestions";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as
      | { analysis?: unknown; criteria?: unknown; provider?: unknown; model?: unknown }
      | null;

    const analysis = body?.analysis as ResumeAnalysis | undefined;
    if (!analysis || typeof analysis !== "object") {
      return NextResponse.json({ error: "Missing analysis." }, { status: 400 });
    }

    const criteria: HrCriteria = parseHrCriteriaJson(
      typeof body?.criteria === "string"
        ? (body?.criteria as string)
        : JSON.stringify(body?.criteria ?? null),
    );

    const out = await generateInterviewQuestions(analysis, criteria, body ?? undefined);
    return NextResponse.json(out);
  } catch (err) {
    const mapped = llmErrorResponse(
      err,
      "Interview questions are not configured on the server.",
    );
    if (mapped) return mapped;

    console.error("[interview-questions]", err);
    return NextResponse.json(
      { error: "Something went wrong while generating questions." },
      { status: 500 },
    );
  }
}

