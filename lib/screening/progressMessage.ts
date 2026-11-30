import type { RunProgress } from "@/lib/screening/pollRun";

const QUEUED_MESSAGES = ["Uploading your resumes…", "Getting the screening ready…"] as const;

const RUNNING_MESSAGES = [
  "Reading each resume…",
  "Matching resume text to your criteria…",
  "Rating every requirement with cited evidence…",
  "Ranking the candidates…",
] as const;

export const FINISHING_MESSAGE = "Preparing your report…";

/**
 * The line shown on the screening progress screen. `tick` advances every few seconds so the text
 * keeps changing while the work runs; it is for the eye only, the bar and counts carry the facts.
 */
export function progressMessage(progress: RunProgress | null, tick: number): string {
  if (!progress || progress.status === "queued") return QUEUED_MESSAGES[tick % QUEUED_MESSAGES.length];
  if (progress.status === "done" || progress.completed + progress.failed >= progress.total) return FINISHING_MESSAGE;
  return RUNNING_MESSAGES[tick % RUNNING_MESSAGES.length];
}
