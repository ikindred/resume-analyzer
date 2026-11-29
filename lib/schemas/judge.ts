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

/** Narrative only: never enters the ranking math. */
export const summaryWire = z.object({
  strengths: z.array(z.string()),
  concerns: z.array(z.string()),
});

export type SummaryWire = z.infer<typeof summaryWire>;
