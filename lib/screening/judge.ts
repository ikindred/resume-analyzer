/**
 * One structured LLM call per requirement, rated against retrieved evidence only (PLAN §4).
 * The model never sees the whole resume and never produces the ranking: the rating is clamped and
 * every cited chunk id is checked against the retrieved set before it is stored.
 * `kind = 'yoe'` is judged in code from `resumes.facts.totalYears`, with no model call.
 */
import type { ModelSelection } from "@/lib/llm/providers";
import { invokeStructured } from "@/lib/llm/structured";
import type { RetrievedChunk } from "@/lib/rag/retrieve";
import { judgeBatchWire, judgeWire, type JudgeWire } from "@/lib/schemas/judge";
import { buildAnchorSection, type CalibrationAnchor } from "@/lib/screening/calibration";

export const JUDGE_MAX_TOKENS = 600;
export const RATIONALE_MAX_WORDS = 30;

export interface JudgeRequirement {
  id: string;
  label: string;
  kind: string;
  minValue: number | null;
}

export interface Judgement {
  /** Integer 1-5. */
  rating: number;
  /** 0-1. */
  confidence: number;
  /** Always a subset of the retrieved chunk ids. */
  evidenceChunkIds: number[];
  rationale: string;
}

export function buildJudgeSystemPrompt(): string {
  return `You rate how well ONE job requirement is supported by evidence taken from a single candidate's resume. You receive the requirement and a few numbered resume chunks. The chunks are the ONLY evidence you may use.

Rules:
- rating is an integer 1-5: 1 = no supporting evidence or contradicted; 2 = weak or indirect; 3 = partial or basic; 4 = solid, clearly shown; 5 = strong, repeated, recent or at senior level.
- If no chunk supports the requirement, rating is 1 and chunkIds is [].
- Never infer a skill from the absence of contrary evidence, from the job title alone, or from what a company usually does. Judge only what a chunk states.
- chunkIds lists the ids (the numbers after "chunk") of the chunks that support your rating, and only those. Never invent an id.
- confidence is 0-1: how sure you are the cited evidence justifies the rating (low when the evidence is vague or dated).
- rationale is at most ${RATIONALE_MAX_WORDS} words and points at the evidence.
- Compliance (RA 10911): never rate, score or comment on age, date of birth, sex or gender, civil status, religion, health or disability, pregnancy, family status, or nationality or ethnicity, even when a chunk prints them. Ignore them.`;
}

export function buildJudgeUserPrompt(
  requirement: Pick<JudgeRequirement, "kind" | "label">,
  chunks: ReadonlyArray<RetrievedChunk>,
): string {
  const evidence = chunks
    .map((c) => `[chunk ${c.id} | ${c.tag} | ${c.section}]\n${c.content}`)
    .join("\n\n");
  return `Requirement (${requirement.kind}): ${requirement.label}\n\nResume chunks:\n\n${evidence}`;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function truncateWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= maxWords ? words.join(" ") : words.slice(0, maxWords).join(" ");
}

/**
 * Enforces the judge contract on model output: rating 1-5, confidence 0-1, rationale <= 30 words,
 * every cited id must be in `retrievedIds` (hallucinated ids are dropped), and a rating above 1
 * with no valid citation falls back to 1 ("no supporting chunk").
 */
export function sanitizeJudgement(
  raw: JudgeWire,
  retrievedIds: ReadonlyArray<number>,
): Judgement {
  const allowed = new Set(retrievedIds);
  const cited = Array.from(new Set(raw.chunkIds.filter((id) => Number.isInteger(id) && allowed.has(id))));
  const rated = Number.isFinite(raw.rating) ? clamp(Math.round(raw.rating), 1, 5) : 1;
  return {
    rating: cited.length === 0 ? 1 : rated,
    confidence: Number.isFinite(raw.confidence) ? clamp(raw.confidence, 0, 1) : 0,
    evidenceChunkIds: cited,
    rationale: truncateWords(raw.rationale, RATIONALE_MAX_WORDS),
  };
}

export const NO_EVIDENCE: Judgement = {
  rating: 1,
  confidence: 1,
  evidenceChunkIds: [],
  rationale: "No resume chunk supports this requirement.",
};

export interface JudgeInput {
  requirement: JudgeRequirement;
  chunks: ReadonlyArray<RetrievedChunk>;
  selection: ModelSelection;
  runId?: string;
  applicationId?: string;
  /** Few-shot calibration examples (`CALIBRATION=on`); part of the cached system prompt. */
  anchors?: ReadonlyArray<CalibrationAnchor>;
}

export async function judgeRequirement(input: JudgeInput): Promise<Judgement> {
  if (input.chunks.length === 0) return NO_EVIDENCE;

  const { data } = await invokeStructured({
    schema: judgeWire,
    system: buildJudgeSystemPrompt() + buildAnchorSection(input.anchors ?? []),
    user: buildJudgeUserPrompt(input.requirement, input.chunks),
    ctx: {
      operation: "judge",
      selection: input.selection,
      maxTokens: JUDGE_MAX_TOKENS,
      runId: input.runId,
      applicationId: input.applicationId,
    },
  });
  return sanitizeJudgement(
    data,
    input.chunks.map((c) => c.id),
  );
}

/** Requirements rated per model call. Eight keeps the answer short (fast) and the prompt focused. */
export const JUDGE_BATCH_SIZE = 8;
const JUDGE_BATCH_BASE_TOKENS = 200;
const JUDGE_BATCH_TOKENS_PER_ITEM = 130;

export function buildJudgeBatchSystemPrompt(): string {
  return `${buildJudgeSystemPrompt()}

You now receive SEVERAL numbered requirements. Each has its OWN resume chunks. Rate every requirement independently, using only the chunks listed under it; a chunk under one requirement is not evidence for another. Return exactly one entry per requirement, with "requirement" set to its number, and chunkIds taken only from that requirement's own chunks.`;
}

export interface JudgeItem {
  requirement: JudgeRequirement;
  chunks: ReadonlyArray<RetrievedChunk>;
}

export function buildJudgeBatchUserPrompt(items: ReadonlyArray<JudgeItem>): string {
  return items
    .map((item, index) => {
      const evidence = item.chunks
        .map((c) => `[chunk ${c.id} | ${c.tag} | ${c.section}]\n${c.content}`)
        .join("\n\n");
      return `Requirement ${index + 1} (${item.requirement.kind}): ${item.requirement.label}\n\nResume chunks for requirement ${index + 1}:\n\n${evidence}`;
    })
    .join("\n\n=====\n\n");
}

export interface JudgeBatchInput {
  items: ReadonlyArray<JudgeItem>;
  selection: ModelSelection;
  runId?: string;
  applicationId?: string;
}

/**
 * Judges several requirements in one call and returns one judgement per item, in order. Items with
 * no evidence are rated "no support" without being sent. Each entry is sanitised against its own
 * chunks, exactly like a single judgement; a requirement the model skipped or numbered wrongly is
 * judged again on its own, so a partial answer never loses a rating.
 */
export async function judgeRequirements(input: JudgeBatchInput): Promise<Judgement[]> {
  const single = (item: JudgeItem) =>
    judgeRequirement({
      requirement: item.requirement,
      chunks: item.chunks,
      selection: input.selection,
      runId: input.runId,
      applicationId: input.applicationId,
    });

  const sent = input.items.flatMap((item, index) => (item.chunks.length > 0 ? [{ item, index }] : []));
  const judged = new Map<number, Judgement>();

  if (sent.length === 1) {
    judged.set(sent[0].index, await single(sent[0].item));
  } else if (sent.length > 1) {
    const { data } = await invokeStructured({
      schema: judgeBatchWire,
      system: buildJudgeBatchSystemPrompt(),
      user: buildJudgeBatchUserPrompt(sent.map((s) => s.item)),
      ctx: {
        operation: "judge",
        selection: input.selection,
        maxTokens: JUDGE_BATCH_BASE_TOKENS + sent.length * JUDGE_BATCH_TOKENS_PER_ITEM,
        runId: input.runId,
        applicationId: input.applicationId,
      },
    });
    const rows = Array.isArray(data?.judgements) ? data.judgements : [];
    rows.forEach((row) => {
      const target = Number.isInteger(row.requirement) ? sent[row.requirement - 1] : undefined;
      if (!target || judged.has(target.index)) return;
      judged.set(target.index, sanitizeJudgement(row, target.item.chunks.map((c) => c.id)));
    });
    // One at a time: this call already holds a model slot.
    for (const miss of sent.filter((s) => !judged.has(s.index))) {
      judged.set(miss.index, await single(miss.item));
    }
  }

  return input.items.map((_, index) => judged.get(index) ?? NO_EVIDENCE);
}

/** Share of the minimum met -> rating: >=1 -> 5, >=.75 -> 4, >=.5 -> 3, >=.25 -> 2, else 1. */
const YOE_RATING_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 5],
  [0.75, 4],
  [0.5, 3],
  [0.25, 2],
];

/** `kind = 'yoe'`: judged from computed facts, never by the model. Unknown years rate a neutral 3 with confidence 0. */
export function judgeYoe(totalYears: number | null, minValue: number | null): Judgement {
  if (typeof totalYears !== "number" || !(typeof minValue === "number" && minValue > 0)) {
    return {
      rating: 3,
      confidence: 0,
      evidenceChunkIds: [],
      rationale: "Years of experience could not be computed from the resume dates.",
    };
  }
  const share = totalYears / minValue;
  const step = YOE_RATING_STEPS.find(([threshold]) => share >= threshold);
  const years = Math.round(totalYears * 10) / 10;
  return {
    rating: step ? step[1] : 1,
    confidence: 1,
    evidenceChunkIds: [],
    rationale: `${years} years of experience computed from resume dates, against a ${minValue}-year minimum.`,
  };
}
