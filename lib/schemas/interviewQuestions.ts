import { z } from "zod";

export const interviewQuestionsWire = z.object({
  questions: z.array(
    z.object({
      topic: z.string(),
      question: z.string(),
      why: z.string(),
    }),
  ),
});

export type InterviewQuestionsWire = z.infer<typeof interviewQuestionsWire>;
