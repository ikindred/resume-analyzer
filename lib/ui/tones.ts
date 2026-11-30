/**
 * Pure style maps for the UI primitives (docs/v2/design/README.md tokens). Colors are semantic
 * Tailwind classes backed by CSS variables, so they follow light/dark mode. Meaning is never
 * carried by color alone: every tone is paired with a text label by the components.
 */
import type { ApplicationStatus } from "@/lib/schemas/applications";

export type Tone = "neutral" | "accent" | "gate" | "ok" | "info" | "danger";

export const TONE_CLASSES: Readonly<Record<Tone, string>> = {
  neutral: "bg-subtle text-body",
  accent: "bg-accent-soft text-accent-deep",
  gate: "bg-gate-soft text-gate-text",
  ok: "bg-ok-soft text-ok-text",
  info: "bg-info-soft text-info-text",
  danger: "bg-danger-soft text-danger-text",
};

/** Text-only color for a tone (small labels that sit on a plain surface). */
export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  neutral: "text-body",
  accent: "text-accent-deep",
  gate: "text-gate-text",
  ok: "text-ok-text",
  info: "text-info-text",
  danger: "text-danger-text",
};

const STATUS_TONE: Readonly<Record<ApplicationStatus, Tone>> = {
  screened: "neutral",
  shortlisted: "ok",
  interview: "info",
  offer: "accent",
  rejected: "danger",
};

const STATUS_LABEL: Readonly<Record<ApplicationStatus, string>> = {
  screened: "Screened",
  shortlisted: "Shortlisted",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
};

export function statusTone(status: string): Tone {
  return STATUS_TONE[status as ApplicationStatus] ?? "neutral";
}

export function statusLabel(status: string): string {
  return STATUS_LABEL[status as ApplicationStatus] ?? status;
}

const KIND_TONE: Readonly<Record<string, Tone>> = {
  must: "accent",
  yoe: "accent",
  nice: "neutral",
  school: "neutral",
  soft: "gate",
  achievement: "info",
};

const KIND_LABEL: Readonly<Record<string, string>> = {
  must: "Must",
  nice: "Nice",
  soft: "Soft",
  achievement: "Achievement",
  school: "School",
  yoe: "Experience",
};

export function kindTone(kind: string): Tone {
  return KIND_TONE[kind] ?? "neutral";
}

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

/** A rating of 2 or lower on a requirement is a gate risk, so it is amber instead of teal. */
export function ratingDotClass(rating: number, position: number): string {
  if (position > rating) return "bg-track";
  return rating <= 2 ? "bg-gate" : "bg-accent";
}

export const clampPercent = (value: number): number => Math.min(100, Math.max(0, value));
