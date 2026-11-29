import type { ResumeAnalysis } from "@/lib/analyzeResume";
import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import type { ResumeFileKind } from "@/lib/resumeFileFormats";

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** Prefers the vision-read heading name only when it has more name parts than the extracted one. */
export function mergeVisionName(
  analysis: ResumeAnalysis,
  visionName: string,
): ResumeAnalysis {
  const vision = visionName.trim();
  if (!vision) return analysis;
  if (wordCount(vision) <= wordCount(analysis.candidateName ?? "")) return analysis;
  return { ...analysis, candidateName: vision };
}

/**
 * PDF headings are often image-only, so the text name can be short or missing. Reads the
 * heading with a vision model and merges it. Skipped for .docx, OCR'd PDFs (the name is already
 * in the transcription) and stored resumes (no bytes left, and the stored name is already merged).
 */
export async function applyVisionName(
  loaded: { kind: ResumeFileKind; ocr: boolean; buffer: Buffer | null },
  analysis: ResumeAnalysis,
): Promise<ResumeAnalysis> {
  if (loaded.kind !== "pdf" || loaded.ocr || !loaded.buffer) return analysis;
  return mergeVisionName(analysis, await extractNameFromPdfVision(loaded.buffer));
}
