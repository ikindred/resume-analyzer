import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import type { ResumeFileKind } from "@/lib/resumeFileFormats";

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** Anything with a name: a full analysis (v1 routes) or just the extracted body (the run worker). */
interface Named {
  candidateName: string;
}

const MAX_NAME_WORDS = 5;
const MAX_NAME_CHARS = 60;
/** A vision model that declines ("I'm sorry, I can't help with that.") answers in prose, not a name. */
const REFUSAL = /\b(sorry|can't|cannot|can not|unable|assist|help with|as an ai|not able)\b/i;
/**
 * Latin letters (with accents), then spaces, dots, apostrophes and hyphens: no digits, no commas.
 * shortcut: a name in another script is not taken from the vision read; the text-extracted name stays.
 */
const NAME_SHAPE = /^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ.'’\- ]*$/;

/** True for something that reads like a person's name, so a model refusal never becomes one. */
export function isPlausibleName(value: string): boolean {
  const name = value.trim();
  if (!name || name.length > MAX_NAME_CHARS || wordCount(name) > MAX_NAME_WORDS) return false;
  return NAME_SHAPE.test(name) && !REFUSAL.test(name);
}

/** Prefers the vision-read heading name only when it is a plausible name with more parts than the extracted one. */
export function mergeVisionName<T extends Named>(analysis: T, visionName: string): T {
  const vision = visionName.trim();
  if (!isPlausibleName(vision)) return analysis;
  if (wordCount(vision) <= wordCount(analysis.candidateName ?? "")) return analysis;
  return { ...analysis, candidateName: vision };
}

/**
 * PDF headings are often image-only, so the text name can be short or missing. Reads the
 * heading with a vision model and merges it. Skipped for .docx, OCR'd PDFs (the name is already
 * in the transcription) and stored resumes (no bytes left, and the stored name is already merged).
 */
export async function applyVisionName<T extends Named>(
  loaded: { kind: ResumeFileKind; ocr: boolean; buffer: Buffer | null },
  analysis: T,
): Promise<T> {
  if (loaded.kind !== "pdf" || loaded.ocr || !loaded.buffer) return analysis;
  return mergeVisionName(analysis, await extractNameFromPdfVision(loaded.buffer));
}
