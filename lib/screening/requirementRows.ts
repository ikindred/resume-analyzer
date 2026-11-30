/**
 * The New screening form edits requirement rows in the browser. These are the pure helpers behind
 * it (so they are unit-tested): rows from extracted criteria, add/remove/weight, and the payload
 * sent to `POST /api/jobs`.
 */
import type { RequirementDraft, RequirementKind } from "@/lib/rag/requirements";
import {
  hasProtectedTrait,
  MAX_REQUIREMENTS,
  MAX_WEIGHT,
  MIN_WEIGHT,
  PROTECTED_TRAIT_MESSAGE,
} from "@/lib/schemas/jobs";

export interface RequirementRow {
  /** Stable React key; never sent to the server. */
  key: string;
  kind: RequirementKind;
  label: string;
  weight: number;
  /** Only for kind = 'yoe'. */
  minValue: number | null;
}

/** Experience rows come from the extractor only: they need a minimum, not a free-text label. */
export const ADDABLE_KINDS: ReadonlyArray<RequirementKind> = [
  "must",
  "nice",
  "soft",
  "achievement",
  "school",
];

export const DEFAULT_ADDED_WEIGHT = 3;

export function rowsFromDrafts(
  drafts: ReadonlyArray<Pick<RequirementDraft, "kind" | "label" | "weight" | "minValue">>,
): RequirementRow[] {
  return drafts.map((d, index) => ({
    key: `seed-${index}`,
    kind: d.kind,
    label: d.label,
    weight: d.weight,
    minValue: d.minValue,
  }));
}

export interface RequirementPayload {
  kind: RequirementKind;
  label: string;
  weight: number;
  minValue: number | null;
}

export function rowsToPayload(rows: ReadonlyArray<RequirementRow>): RequirementPayload[] {
  return rows.map((r) => ({
    kind: r.kind,
    label: r.label.trim(),
    weight: r.weight,
    minValue: r.kind === "yoe" ? r.minValue : null,
  }));
}

export type AddRowResult = { ok: true; rows: RequirementRow[] } | { ok: false; error: string };

export function addRow(
  rows: ReadonlyArray<RequirementRow>,
  input: { key: string; kind: RequirementKind; label: string },
): AddRowResult {
  const label = input.label.trim();
  if (!label) return { ok: false, error: "Type the requirement first." };
  if (hasProtectedTrait(label)) return { ok: false, error: PROTECTED_TRAIT_MESSAGE };
  if (rows.length >= MAX_REQUIREMENTS) {
    return { ok: false, error: `A job can have at most ${MAX_REQUIREMENTS} requirements.` };
  }
  if (rows.some((r) => r.label.trim().toLowerCase() === label.toLowerCase())) {
    return { ok: false, error: "That requirement is already in the list." };
  }
  return {
    ok: true,
    rows: [
      ...rows,
      { key: input.key, kind: input.kind, label, weight: DEFAULT_ADDED_WEIGHT, minValue: null },
    ],
  };
}

export function removeRow(rows: ReadonlyArray<RequirementRow>, key: string): RequirementRow[] {
  return rows.filter((r) => r.key !== key);
}

export function setWeight(
  rows: ReadonlyArray<RequirementRow>,
  key: string,
  weight: number,
): RequirementRow[] {
  const clamped = Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, Math.round(weight)));
  return rows.map((r) => (r.key === key ? { ...r, weight: clamped } : r));
}
