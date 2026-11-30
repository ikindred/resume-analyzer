import { z } from "zod";

const REQUIREMENT_KINDS = ["must", "nice", "soft", "achievement", "school", "yoe"] as const;
export const MAX_REQUIREMENTS = 40;
export const MIN_WEIGHT = 1;
export const MAX_WEIGHT = 5;
const MAX_LABEL_CHARS = 200;
const MAX_JD_CHARS = 20_000;

/**
 * RA 10911 and CLAUDE.md: no age or protected traits in criteria. The extractor already drops
 * them; this catches a recruiter typing one by hand. A heuristic on purpose: it only matches whole
 * words/phrases, so "Language" or "healthcare domain" pass.
 */
const PROTECTED_TRAIT =
  /\b(age|aged|years? old|year-old|date of birth|gender|sex|civil status|marital|married|religion|religious|pregnan\w*|disabilit\w*)\b/i;

export const PROTECTED_TRAIT_MESSAGE =
  "Criteria can't use age, sex, civil status, religion, health or other protected traits (RA 10911).";

export function hasProtectedTrait(label: string): boolean {
  return PROTECTED_TRAIT.test(label);
}

export const requirementSchema = z
  .object({
    kind: z.enum(REQUIREMENT_KINDS),
    label: z
      .string()
      .trim()
      .min(1, "Requirement text is required.")
      .max(MAX_LABEL_CHARS)
      .refine((label) => !hasProtectedTrait(label), PROTECTED_TRAIT_MESSAGE),
    weight: z.number().int().min(MIN_WEIGHT).max(MAX_WEIGHT),
    minValue: z.number().positive().nullable().optional(),
  })
  .refine((r) => r.kind !== "yoe" || (r.minValue ?? 0) > 0, {
    path: ["minValue"],
    message: "An experience requirement needs a minimum number of years.",
  });

export type RequirementInput = z.infer<typeof requirementSchema>;

const requirementsSchema = z
  .array(requirementSchema)
  .min(1, "Add at least one requirement.")
  .max(MAX_REQUIREMENTS);

const titleSchema = z.string().trim().min(1, "Job title is required.").max(200);
const locationSchema = z.string().trim().max(200).nullable();
/** `archived` is only ever set by DELETE /api/jobs/:id. */
const editableStatusSchema = z.enum(["open", "closed"]);

/** POST /api/jobs. `criteria` (HrCriteria JSON) is kept so facts gates (max companies / gaps) survive. */
export const createJobSchema = z.object({
  title: titleSchema,
  jobDescription: z.string().max(MAX_JD_CHARS).default(""),
  location: locationSchema.optional(),
  status: editableStatusSchema.default("open"),
  criteria: z.unknown().optional(),
  requirements: requirementsSchema,
});

export type CreateJobInput = z.infer<typeof createJobSchema>;

/** PATCH /api/jobs/:id. Send `requirements` only when they changed; an identical list is a no-op. */
export const patchJobSchema = z
  .object({
    title: titleSchema.optional(),
    jobDescription: z.string().max(MAX_JD_CHARS).optional(),
    location: locationSchema.optional(),
    status: editableStatusSchema.optional(),
    criteria: z.unknown().optional(),
    requirements: requirementsSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "Nothing to update.",
  });

export type PatchJobInput = z.infer<typeof patchJobSchema>;
