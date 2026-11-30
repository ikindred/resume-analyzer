import { z } from "zod";

/**
 * Shape the model returns for extract-criteria. Matches `HrCriteria` exactly;
 * unknown keys (e.g. a hallucinated `minAge`, RA 10911) are stripped by zod.
 * `parseHrCriteriaJson` stays for client-supplied / saved JSON.
 */
const stringArray = z.array(z.string());
const nullableNumber = z.number().nullable();

export const hrCriteriaWire = z.object({
  mustHaveSkills: stringArray,
  niceToHaveSkills: stringArray,
  softSkills: stringArray,
  personalityTraits: stringArray,
  achievements: stringArray,
  schools: stringArray,
  minYearsExperience: nullableNumber,
  maxGapMonthsAfterCompany: nullableNumber,
  maxGapMonthsAfterGraduation: nullableNumber,
  maxCompanies: nullableNumber,
  notes: z.string(),
});

export type HrCriteriaWire = z.infer<typeof hrCriteriaWire>;
