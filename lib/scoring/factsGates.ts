/**
 * Facts-based gates read from `job_descriptions.criteria` (not exploded into requirements):
 * `maxCompanies` and `maxGapMonthsAfterCompany`, checked against `resumes.facts` computed in code.
 * `maxGapMonthsAfterGraduation` is NOT enforced: `computeFacts` has no post-graduation gap yet.
 * A fact that could not be computed (null) never gates; it is reported in `unknown`.
 */
import type { HrCriteria } from "@/lib/hrCriteria";
import type { ResumeFacts } from "@/lib/scoring/facts";

export interface FactsGateResult {
  /** Human-readable reasons for each failed gate. */
  failed: string[];
  /** Gates that were set but could not be checked (dates unparseable). */
  unknown: string[];
}

export function evaluateFactsGates(
  facts: Partial<ResumeFacts> | null | undefined,
  criteria: Pick<HrCriteria, "maxCompanies" | "maxGapMonthsAfterCompany">,
): FactsGateResult {
  const failed: string[] = [];
  const unknown: string[] = [];

  const { maxCompanies, maxGapMonthsAfterCompany } = criteria;

  if (maxCompanies !== null) {
    const count = facts?.companyCount;
    if (typeof count !== "number") unknown.push("maxCompanies");
    else if (count > maxCompanies) failed.push(`${count} companies, more than the allowed ${maxCompanies}`);
  }

  if (maxGapMonthsAfterCompany !== null) {
    const gaps = facts?.gaps;
    if (!Array.isArray(gaps)) {
      unknown.push("maxGapMonthsAfterCompany");
    } else {
      gaps
        .filter((gap) => gap.months > maxGapMonthsAfterCompany)
        .forEach((gap) =>
          failed.push(
            `${gap.months}-month gap after ${gap.after || "a role"}, more than the allowed ${maxGapMonthsAfterCompany}`,
          ),
        );
    }
  }

  return { failed, unknown };
}
