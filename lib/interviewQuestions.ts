import type { ResumeAnalysis } from "@/lib/analyzeResume";
import type { HrCriteria } from "@/lib/hrCriteria";
import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { resolveSelection, type SelectionInput } from "@/lib/llm/selection";
import { invokeStructured } from "@/lib/llm/structured";
import { interviewQuestionsWire } from "@/lib/schemas/interviewQuestions";

export type InterviewQuestion = {
  topic: string;
  question: string;
  why: string;
};

export type InterviewQuestionsResponse = {
  questions: InterviewQuestion[];
};

const MAX_JSON_CHARS = 40_000;
const MAX_TOKENS = 1500;

function buildSystemPrompt(): string {
  return `You are an expert recruiter and hiring manager. Generate interview questions tailored to the candidate and the HR screening criteria.

Fields: topic (e.g. React, System design, Ownership), question, why (what this validates, tied to resume evidence or missing evidence).

Rules:
- Create 8-12 questions.
- Prefer questions that validate must-have skills and clarify risks/gaps.
- Include at least 2 questions that probe impact/ownership with concrete examples.
- Never ask about or hint at age, sex/gender, civil or family status, religion, health or disability, pregnancy, or nationality/ethnicity.
- Keep questions concise and actionable.`;
}

export async function generateInterviewQuestions(
  analysis: ResumeAnalysis,
  criteria: HrCriteria = EMPTY_HR_CRITERIA,
  selection?: SelectionInput,
): Promise<InterviewQuestionsResponse> {
  const resolved = resolveSelection(selection, "judge");
  const payload = JSON.stringify({ analysis, criteria });
  const input = payload.length > MAX_JSON_CHARS ? payload.slice(0, MAX_JSON_CHARS) : payload;

  const { data } = await invokeStructured({
    schema: interviewQuestionsWire,
    system: buildSystemPrompt(),
    user: `Candidate + criteria (JSON):\n${input}`,
    ctx: { operation: "questions", selection: resolved, maxTokens: MAX_TOKENS },
  });

  return data;
}
