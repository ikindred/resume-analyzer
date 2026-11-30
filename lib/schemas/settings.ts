import { z } from "zod";
import { PROVIDER_IDS, isAllowedModel, type ProviderId } from "@/lib/llm/providers";

export const MIN_RETENTION_MONTHS = 1;
export const MAX_RETENTION_MONTHS = 120;
const MAX_USD_TO_PHP = 1000;
const MAX_PRICE_PER_MTOK = 10_000;

/** PUT /api/settings: the whole form at once, so provider and models can never disagree. */
export const settingsInputSchema = z
  .object({
    defaultProvider: z.enum(PROVIDER_IDS as [ProviderId, ...ProviderId[]]),
    defaultExtractModel: z.string().trim().min(1),
    defaultJudgeModel: z.string().trim().min(1),
    retentionMonths: z.number().int().min(MIN_RETENTION_MONTHS).max(MAX_RETENTION_MONTHS),
    /** Display only; null removes the setting (the UI then shows USD). */
    usdToPhp: z.number().positive().max(MAX_USD_TO_PHP).nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const checks = [
      { path: "defaultExtractModel", model: value.defaultExtractModel },
      { path: "defaultJudgeModel", model: value.defaultJudgeModel },
    ] as const;
    checks.forEach(({ path, model }) => {
      if (!isAllowedModel(value.defaultProvider, model)) {
        ctx.addIssue({
          code: "custom",
          path: [path],
          message: `"${model}" is not an allowed ${value.defaultProvider} model.`,
        });
      }
    });
  });

export type SettingsInput = z.infer<typeof settingsInputSchema>;

const price = z.number().min(0).max(MAX_PRICE_PER_MTOK);

/** POST /api/settings/pricing: always a NEW dated row; existing rows are never edited. */
export const pricingInputSchema = z
  .object({
    model: z.string().trim().min(1),
    effectiveFrom: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date as YYYY-MM-DD.")
      .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Not a valid date."),
    inputPerMtokUsd: price,
    outputPerMtokUsd: price,
    cachedInputPerMtokUsd: price.nullable().optional(),
    cacheWritePerMtokUsd: price.nullable().optional(),
  })
  .strict();

export type PricingInput = z.infer<typeof pricingInputSchema>;
