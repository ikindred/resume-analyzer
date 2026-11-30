import { z } from "zod";

/** Most candidates one "Add to job & screen" call (or one "top 20" run) may add. */
export const MAX_POOL_ADD = 20;

export const poolFiltersSchema = z.object({
  /** Each skill must appear (keyword match) in some chunk of the resume. */
  skills: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  minYears: z.number().min(0).max(60).optional(),
  excludeRejected: z.boolean().optional(),
  screenedWithinMonths: z.number().int().min(1).max(120).optional(),
});

export type PoolFilters = z.infer<typeof poolFiltersSchema>;

export const searchRequestSchema = z
  .object({
    query: z.string().trim().max(500).optional(),
    jobId: z.string().uuid().optional(),
    filters: poolFiltersSchema.optional(),
  })
  .refine((v) => Boolean(v.query) || Boolean(v.jobId), {
    message: "Enter a search or pick a job to match against.",
  });

export type SearchRequest = z.infer<typeof searchRequestSchema>;

export const addToJobRequestSchema = z.object({
  jobId: z.string().uuid(),
  candidateIds: z.array(z.string().uuid()).min(1).max(MAX_POOL_ADD),
  provider: z.string().optional(),
  model: z.string().optional(),
});

export type AddToJobRequest = z.infer<typeof addToJobRequestSchema>;
