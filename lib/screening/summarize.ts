/**
 * Narrative summary of one screened application (strengths / concerns citing chunk tags).
 * It reads the finished ratings; it never changes a score, a gate or the order.
 */
import type { ModelSelection } from "@/lib/llm/providers";
import { invokeStructured } from "@/lib/llm/structured";
import { summaryWire } from "@/lib/schemas/judge";
import { isAiFit, type AiFit } from "@/lib/scoring/recommendation";

export const SUMMARY_MAX_TOKENS = 700;
const MAX_ITEMS = 5;

export interface SummaryCriterion {
  label: string;
  kind: string;
  rating: number;
  rationale: string;
  /** Display tags of the cited chunks, e.g. ["exp-1", "skills"]. */
  tags: string[];
}

export interface ApplicationNarrative {
  strengths: string[];
  concerns: string[];
  /** The model's overall read of the fit; null when it returned anything else. */
  fit: AiFit | null;
}

export interface SummarizeInput {
  criteria: ReadonlyArray<SummaryCriterion>;
  gated: boolean;
  gateReasons: ReadonlyArray<string>;
  selection: ModelSelection;
  runId?: string;
  applicationId?: string;
}

export function buildSummarySystemPrompt(): string {
  return `You write a short recruiter note about one candidate from per-requirement ratings that were already computed. You receive each requirement with its 1-5 rating, a rationale and the tags of the resume chunks that support it (for example exp-1, skills).

Rules:
- strengths: up to ${MAX_ITEMS} short bullet sentences about the best-supported requirements. concerns: up to ${MAX_ITEMS} about low ratings, missing evidence or gate failures.
- Cite the supporting chunk tags in square brackets, for example [exp-1]. Cite only tags that were given; a concern about missing evidence needs no tag.
- fit: your overall read of how well the evidence covers the role, exactly one of "strong" (nearly everything required is well supported), "moderate" (a real fit with some gaps) or "weak" (major requirements are unsupported or the profile does not match the role). Base it only on the ratings given.
- Use only the information given. Do not add facts, do not restate a score, do not recommend hiring or rejecting.
- Compliance (RA 10911): never mention age, date of birth, sex or gender, civil status, religion, health or disability, pregnancy, family status, or nationality or ethnicity.`;
}

export function buildSummaryUserPrompt(input: Pick<SummarizeInput, "criteria" | "gated" | "gateReasons">): string {
  const lines = input.criteria.map(
    (c) =>
      `- (${c.kind}) ${c.label}: rating ${c.rating}/5. ${c.rationale}${c.tags.length > 0 ? ` Evidence: ${c.tags.join(", ")}.` : " Evidence: none."}`,
  );
  const gate = input.gated
    ? `\n\nThis candidate is gated${input.gateReasons.length > 0 ? `: ${input.gateReasons.join("; ")}` : " (a must-have is rated 2 or lower)"}.`
    : "";
  return `Requirement ratings:\n${lines.join("\n")}${gate}`;
}

/** Null when the call fails: the narrative is optional and must not fail a screening. */
export async function summarizeApplication(
  input: SummarizeInput,
): Promise<ApplicationNarrative | null> {
  try {
    const { data } = await invokeStructured({
      schema: summaryWire,
      system: buildSummarySystemPrompt(),
      user: buildSummaryUserPrompt(input),
      ctx: {
        operation: "summary",
        selection: input.selection,
        maxTokens: SUMMARY_MAX_TOKENS,
        runId: input.runId,
        applicationId: input.applicationId,
      },
    });
    const clean = (items: string[]): string[] =>
      items.map((s) => s.trim()).filter(Boolean).slice(0, MAX_ITEMS);
    // Optional on purpose: a model that leaves it out must not cost the whole narrative.
    const fit = typeof data.fit === "string" ? data.fit.trim().toLowerCase() : "";
    return {
      strengths: clean(data.strengths),
      concerns: clean(data.concerns),
      fit: isAiFit(fit) ? fit : null,
    };
  } catch (err) {
    console.error("[screening] summary failed", err);
    return null;
  }
}
