import { z } from "zod";

const ISO_DATE_OR_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const dateParam = z
  .string()
  .regex(ISO_DATE_OR_TIMESTAMP, "Use an ISO date (YYYY-MM-DD) or timestamp.")
  .refine((v) => !Number.isNaN(Date.parse(v)), "Not a valid date.");

/** Query string of `GET /api/usage`. */
export const usageQuerySchema = z.object({
  runId: z.uuid().optional(),
  from: dateParam.optional(),
  to: dateParam.optional(),
});

export type UsageQuery = z.infer<typeof usageQuerySchema>;
