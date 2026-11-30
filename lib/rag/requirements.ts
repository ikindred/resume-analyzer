/**
 * Job criteria → one requirement row per criterion (PLAN §2 `job_requirements`). Pure.
 * A requirement is what Phase 4's judge rates one candidate against; `yoe` is judged in code.
 */
import type { HrCriteria } from "@/lib/hrCriteria";

export type RequirementKind = "must" | "nice" | "soft" | "achievement" | "school" | "yoe";

export interface RequirementDraft {
  ordinal: number;
  kind: RequirementKind;
  label: string;
  /** 1..5; `HrCriteria` carries no weights yet, so these are per-kind defaults. */
  weight: number;
  /** Only for kind = 'yoe'. */
  minValue: number | null;
}

export const DEFAULT_WEIGHTS: Readonly<Record<RequirementKind, number>> = {
  must: 5,
  yoe: 4,
  achievement: 3,
  nice: 2,
  soft: 2,
  school: 1,
};

function unique(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const label = raw.trim();
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function yearsLabel(years: number): string {
  return `At least ${years} ${years === 1 ? "year" : "years"} of experience`;
}

/**
 * Not exploded here: max gap after a company / after graduation, max companies and notes.
 * Those are facts-based gates for Phase 4 and stay in `job_descriptions.criteria`.
 */
export function explodeCriteria(criteria: HrCriteria): RequirementDraft[] {
  const rows: Array<Omit<RequirementDraft, "ordinal">> = [];
  const add = (kind: RequirementKind, labels: string[]) => {
    for (const label of unique(labels)) {
      rows.push({ kind, label, weight: DEFAULT_WEIGHTS[kind], minValue: null });
    }
  };

  add("must", criteria.mustHaveSkills);
  const years = criteria.minYearsExperience;
  if (typeof years === "number" && Number.isFinite(years) && years > 0) {
    rows.push({ kind: "yoe", label: yearsLabel(years), weight: DEFAULT_WEIGHTS.yoe, minValue: years });
  }
  add("nice", criteria.niceToHaveSkills);
  add("soft", [...criteria.softSkills, ...criteria.personalityTraits]);
  add("achievement", criteria.achievements);

  // Schools are alternatives: one row per school would penalize everyone for N-1 of them.
  const schools = unique(criteria.schools);
  if (schools.length > 0) {
    const label =
      schools.length === 1 ? `Graduated from ${schools[0]}` : `Graduated from one of: ${schools.join(", ")}`;
    rows.push({ kind: "school", label, weight: DEFAULT_WEIGHTS.school, minValue: null });
  }

  return rows.map((row, i) => ({ ...row, ordinal: i + 1 }));
}
