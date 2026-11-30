/**
 * Grounded interview questions (PLAN Phase 6): built from the requirements the screening found weak or
 * uncertain, with their rationale and the resume text they cite. Every returned question links to one
 * of those requirements; a question naming an unknown tag is dropped. Narrative only: nothing here
 * touches a score, a gate or the order.
 */
import { StructuredOutputError } from "@/lib/llm/errors";
import type { ModelSelection } from "@/lib/llm/providers";
import { invokeStructured } from "@/lib/llm/structured";
import type { NewInterviewQuestion } from "@/lib/records/interviewQuestions";
import { groundedQuestionsWire, type GroundedQuestionsWire } from "@/lib/schemas/interviewQuestions";
import type { CriterionView } from "@/lib/screening/criterionViews";

/** A requirement rated at or below this is weak. */
export const WEAK_RATING_MAX = 3;
/** A judge confidence below this is uncertain, whatever the rating. */
export const LOW_CONFIDENCE = 0.6;
export const MAX_CRITERIA = 10;
/** When nothing is weak or uncertain: probe the most important requirements instead. */
export const FALLBACK_CRITERIA = 3;
export const MAX_QUESTIONS = 10;
export const QUESTIONS_MAX_TOKENS = 2000;
const EVIDENCE_CHUNKS = 3;
const EVIDENCE_CHARS = 600;

export const isWeakCriterion = (view: Pick<CriterionView, "rating" | "confidence">): boolean =>
  view.rating <= WEAK_RATING_MAX || (view.confidence !== null && view.confidence < LOW_CONFIDENCE);

export interface PickedCriteria {
  criteria: CriterionView[];
  /** True when nothing was weak and the top-weighted requirements were taken instead. */
  fallback: boolean;
}

/**
 * Weak or uncertain requirements, weakest first (rating, then confidence, then weight, then the
 * job's order), at most 10. None qualify: the 3 heaviest requirements.
 */
export function pickQuestionCriteria(views: ReadonlyArray<CriterionView>): PickedCriteria {
  const indexed = views.map((view, index) => ({ view, index }));
  const weak = indexed.filter(({ view }) => isWeakCriterion(view));

  if (weak.length > 0) {
    const sorted = weak.sort(
      (a, b) =>
        a.view.rating - b.view.rating ||
        (a.view.confidence ?? 1) - (b.view.confidence ?? 1) ||
        b.view.weight - a.view.weight ||
        a.index - b.index,
    );
    return { criteria: sorted.slice(0, MAX_CRITERIA).map((x) => x.view), fallback: false };
  }
  const heaviest = indexed.sort((a, b) => b.view.weight - a.view.weight || a.index - b.index);
  return { criteria: heaviest.slice(0, FALLBACK_CRITERIA).map((x) => x.view), fallback: true };
}

export const requirementRef = (index: number): string => `R${index + 1}`;

export function buildQuestionsSystemPrompt(): string {
  return `You are an experienced hiring manager preparing interview questions for ONE candidate. You receive job requirements, each tagged R1, R2, ... with the rating (1-5) and confidence the screening gave, a short rationale, and the resume text it cited (if any).

Rules:
- Write 6-10 questions in total. Every question probes exactly one requirement: set requirementRef to its tag (R1, R2, ...). Use only the tags you were given.
- topic: a label of one to three words. question: one open, concise question that lets the candidate show or clarify the skill. When resume text exists, build on it (for example the project or role it names) and ask for a concrete example, decision or result.
- why: one sentence that names the requirement and what the answer would confirm or rule out (weak evidence, missing evidence or an uncertain rating).
- When a requirement has no cited resume text, ask whether and how the candidate has done it, without assuming they have not.
- Use only the information given. Do not invent employers, projects or facts.
- Compliance (RA 10911, RA 10173): never ask about or hint at age or date of birth, sex or gender, civil or marital status, family, children or pregnancy, religion, health or disability, or nationality or ethnicity, even when the resume text prints them. Ask only about skills, work and results.`;
}

const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max).trimEnd()}…`;
};

export function buildQuestionsUserPrompt(
  criteria: ReadonlyArray<CriterionView>,
  options: { jobTitle?: string; fallback?: boolean } = {},
): string {
  const blocks = criteria.map((c, index) => {
    const confidence = c.confidence === null ? "unknown" : c.confidence.toFixed(2);
    const evidence =
      c.chunks.length === 0
        ? "Resume text: none cited."
        : `Resume text:\n${c.chunks
            .slice(0, EVIDENCE_CHUNKS)
            .map((chunk) => `- ${chunk.tag}: "${clip(chunk.text, EVIDENCE_CHARS)}"`)
            .join("\n")}`;
    return `[${requirementRef(index)}] (${c.kind}) ${c.label}\nRating ${c.rating}/5, confidence ${confidence}. Rationale: ${c.rationale || "none"}\n${evidence}`;
  });
  const intro = options.fallback
    ? "No requirement was rated weak. These are the most important requirements: write verification questions that test the depth of the evidence."
    : "These requirements had weak, missing or uncertain evidence in the screening.";
  const job = options.jobTitle ? `Job: ${options.jobTitle}\n` : "";
  return `${job}${intro}\n\n${blocks.join("\n\n")}`;
}

const normalizeRef = (ref: string): string => ref.replace(/[\s[\]()]/g, "").toUpperCase();

/**
 * Keeps only questions that name a supplied tag (so each links to a requirement), drops empty and
 * duplicate questions, and caps the set at 10.
 */
export function mapGroundedQuestions(
  wire: GroundedQuestionsWire,
  criteria: ReadonlyArray<CriterionView>,
): NewInterviewQuestion[] {
  const byRef = new Map(criteria.map((c, index) => [requirementRef(index), c] as const));
  const seen = new Set<string>();
  const out: NewInterviewQuestion[] = [];

  wire.questions.forEach((q) => {
    const criterion = byRef.get(normalizeRef(q.requirementRef));
    const question = q.question.trim();
    const key = question.toLowerCase();
    if (!criterion || !question || seen.has(key) || out.length >= MAX_QUESTIONS) return;
    seen.add(key);
    out.push({
      requirementId: criterion.requirementId,
      topic: q.topic.trim() || criterion.label,
      question,
      why: q.why.trim() || `Probes "${criterion.label}".`,
    });
  });
  return out;
}

export interface GenerateQuestionsInput {
  criteria: ReadonlyArray<CriterionView>;
  fallback?: boolean;
  jobTitle?: string;
  selection: ModelSelection;
  applicationId: string;
}

/** One structured call (ledger operation `questions`). Throws when no question links to a requirement. */
export async function generateGroundedQuestions(
  input: GenerateQuestionsInput,
): Promise<NewInterviewQuestion[]> {
  const { data } = await invokeStructured({
    schema: groundedQuestionsWire,
    system: buildQuestionsSystemPrompt(),
    user: buildQuestionsUserPrompt(input.criteria, { jobTitle: input.jobTitle, fallback: input.fallback }),
    ctx: {
      operation: "questions",
      selection: input.selection,
      maxTokens: QUESTIONS_MAX_TOKENS,
      applicationId: input.applicationId,
    },
  });
  const questions = mapGroundedQuestions(data, input.criteria);
  if (questions.length === 0) {
    throw new StructuredOutputError("The model returned no question that links to a requirement.");
  }
  return questions;
}
