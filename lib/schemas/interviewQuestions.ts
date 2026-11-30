import { z } from "zod";

/**
 * Grounded interview questions (PLAN Phase 6): each question names the requirement it probes with a
 * short tag (R1, R2, ...) taken from the prompt. Every key is required (OpenAI strict structured
 * output); unknown tags are dropped afterwards in `mapGroundedQuestions`.
 */
export const groundedQuestionsWire = z.object({
  questions: z.array(
    z.object({
      requirementRef: z.string(),
      topic: z.string(),
      question: z.string(),
      why: z.string(),
    }),
  ),
});

export type GroundedQuestionsWire = z.infer<typeof groundedQuestionsWire>;
