import { z } from "zod";

export const APPLICATION_STATUSES = [
  "screened",
  "shortlisted",
  "interview",
  "offer",
  "rejected",
] as const;

export const applicationStatusSchema = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof applicationStatusSchema>;

/** PATCH /api/applications/:id. At least one field; `recruiterRating: null` clears the rating. */
export const patchApplicationSchema = z
  .object({
    status: applicationStatusSchema.optional(),
    recruiterRating: z.number().int().min(1).max(5).nullable().optional(),
  })
  .strict()
  .refine((v) => v.status !== undefined || v.recruiterRating !== undefined, {
    message: "Provide status and/or recruiterRating.",
  });
export type PatchApplicationInput = z.infer<typeof patchApplicationSchema>;
