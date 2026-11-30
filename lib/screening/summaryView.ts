/** Reads `applications.summary` for display. v2 rows hold bullet arrays; v1 (backfilled) hold strings. */
import type { FactsGateResult } from "@/lib/scoring/factsGates";
import { isAiFit, type AiFit } from "@/lib/scoring/recommendation";

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const toList = (value: unknown): string[] =>
  typeof value === "string" ? (value.trim() ? [value.trim()] : []) : strings(value);

export function narrative(summary: unknown): { strengths: string[]; concerns: string[] } {
  const s = (summary ?? {}) as Record<string, unknown>;
  return { strengths: toList(s.strengths), concerns: toList(s.concerns) };
}

/** The model's stored overall fit read; null for screenings from before it existed. */
export function readFit(summary: unknown): AiFit | null {
  const fit = ((summary ?? {}) as Record<string, unknown>).fit;
  return isAiFit(fit) ? fit : null;
}

/** Failed and unverifiable facts gates (max companies / gap), when the pipeline stored them. */
export function readGates(summary: unknown): FactsGateResult {
  const gates = ((summary ?? {}) as Record<string, unknown>).gates as
    | Record<string, unknown>
    | undefined;
  return { failed: strings(gates?.failed), unknown: strings(gates?.unknown) };
}
