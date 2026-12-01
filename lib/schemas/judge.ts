import { z } from "zod";

/**
 * What the model returns when judging ONE requirement against retrieved chunks. Every key is
 * required (OpenAI strict structured output); bounds are enforced afterwards in
 * `sanitizeJudgement` because JSON-schema bounds are not portable across providers.
 */
export const judgeWire = z.object({
  rating: z.number(),
  confidence: z.number(),
  chunkIds: z.array(z.number()),
  rationale: z.string(),
});

export type JudgeWire = z.infer<typeof judgeWire>;

/**
 * Several requirements judged in one call: one entry per requirement, matched by its 1-based number
 * in the prompt. Each entry is the same shape as a single judgement.
 */
export const judgeBatchWire = z.object({
  judgements: z.array(
    z.object({
      requirement: z.number(),
      rating: z.number(),
      confidence: z.number(),
      chunkIds: z.array(z.number()),
      rationale: z.string(),
    }),
  ),
});

export type JudgeBatchWire = z.infer<typeof judgeBatchWire>;

/**
 * Narrative plus the model's overall read of the fit ("strong" | "moderate" | "weak"). Never enters
 * the ranking math: it can only hold a candidate back in the report (`lib/scoring/recommendation.ts`).
 * A plain string because JSON-schema enums are not portable across providers; it is validated after.
 */
export const summaryWire = z.object({
  strengths: z.array(z.string()),
  concerns: z.array(z.string()),
  fit: z.string(),
});

export type SummaryWire = z.infer<typeof summaryWire>;
