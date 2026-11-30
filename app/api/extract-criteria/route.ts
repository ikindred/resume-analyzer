import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { resolveSelection } from "@/lib/llm/selection";
import { invokeStructured } from "@/lib/llm/structured";
import { hrCriteriaWire } from "@/lib/schemas/criteria";
import { loadEffectiveEnv } from "@/lib/settings/settings";

export const runtime = "nodejs";

const MAX_JD_CHARS = 20_000;
const MAX_TOKENS = 1200;

function buildSystemPrompt(): string {
  return `You are an expert HR recruiter. Convert the provided job description into an HR screening criteria object.

Rules:
- Use arrays of strings for list fields; use [] if not specified.
- Only set numeric fields when explicitly stated or strongly implied by the job description; otherwise use null.
- Compliance (RA 10911): never output or imply any requirement based on age, date of birth, sex/gender, civil status, religion, health or disability, pregnancy, family status, or nationality/ethnicity. If the job description contains one, ignore it and do not repeat it in "notes".
- Keep list entries short and specific (e.g. "React", "Node.js", "PostgreSQL").
- Put anything ambiguous or non-structurable into "notes".`;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as
      | { jobDescription?: unknown; provider?: unknown; model?: unknown }
      | null;

    const raw = body?.jobDescription;
    if (typeof raw !== "string" || !raw.trim()) {
      return NextResponse.json(
        { error: "Missing jobDescription. Paste a job description and try again." },
        { status: 400 },
      );
    }

    const selection = resolveSelection(body ?? undefined, "extract", await loadEffectiveEnv());
    const jd = raw.length > MAX_JD_CHARS ? raw.slice(0, MAX_JD_CHARS) : raw;

    const { data } = await invokeStructured({
      schema: hrCriteriaWire,
      system: buildSystemPrompt(),
      user: `Job description:\n\n${jd}`,
      ctx: { operation: "criteria", selection, maxTokens: MAX_TOKENS },
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = llmErrorResponse(
      err,
      "Resume analysis is not configured on the server.",
    );
    if (mapped) return mapped;
    console.error("[extract-criteria]", err);
    return NextResponse.json(
      { error: "Something went wrong while extracting criteria." },
      { status: 500 },
    );
  }
}
