import { extractResumeText } from "@/lib/extractResumeText";
import { MAX_RESUME_BYTES } from "@/lib/ingest/limits";
import type { ResumeFileKind } from "@/lib/resumeFileFormats";
import { getResumeFileKind } from "@/lib/resumeFileFormats";
import { transcribeScannedPdfVision } from "@/lib/transcribeScannedPdfVision";

/** OCR output shorter than this is treated as a failed transcription. */
const MIN_OCR_CHARS = 100;

export type ReadResumeResult =
  | {
      ok: true;
      kind: ResumeFileKind;
      buffer: Buffer;
      text: string;
      /** True when the text came from the vision OCR fallback. */
      ocr: boolean;
    }
  | { ok: false; status: 400 | 413; error: string };

const fail = (status: 400 | 413, error: string): ReadResumeResult => ({
  ok: false,
  status,
  error,
});

/**
 * Upload → text for both `/api/analyze` and `/api/rank`: validates type and
 * size, extracts text (unpdf / mammoth) and falls back to vision OCR for
 * image-only PDFs. Expected problems return `{ ok: false }`; unexpected
 * failures throw so the caller decides how to report them.
 */
export async function readResume(file: File): Promise<ReadResumeResult> {
  const kind = getResumeFileKind(file);
  if (!kind) {
    return fail(
      400,
      "Invalid file type. Upload a PDF or Word document (.docx). Legacy .doc is not supported—save as .docx or PDF and try again.",
    );
  }

  if (file.size > MAX_RESUME_BYTES) {
    return fail(413, "File is too large. Maximum size is 5MB.");
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const extracted = await extractResumeText(kind, buffer, {
    preserveEmptyPdfForOcr: kind === "pdf",
  });

  if ("error" in extracted) {
    switch (extracted.error.kind) {
      case "password_pdf":
        return fail(
          400,
          "This PDF is password-protected. Remove the password and try again.",
        );
      case "empty_pdf":
        return fail(
          400,
          "Could not extract text from this PDF. It may be empty, scanned, or image-only.",
        );
      case "bad_docx":
        return fail(
          400,
          "Could not read this Word file. It may be corrupted or not a valid .docx.",
        );
      case "empty_docx":
        return fail(
          400,
          "Could not extract text from this document. It may be empty.",
        );
    }
  }

  if (kind === "pdf" && extracted.pdfTextKind === "image-only") {
    const ocrText = (await transcribeScannedPdfVision(buffer))?.trim() ?? "";
    if (ocrText.length < MIN_OCR_CHARS) {
      // "Image-only" also covers a short real text layer (< 500 chars). When OCR cannot beat
      // it, a usable layer is better than rejecting a resume we can already read.
      const layerText = extracted.text.trim();
      if (layerText.length >= MIN_OCR_CHARS) {
        return { ok: true, kind, buffer, text: layerText, ocr: false };
      }
      return fail(
        400,
        "Could not extract text from this resume. Please upload a text-based PDF or a clearer scan.",
      );
    }
    return { ok: true, kind, buffer, text: ocrText, ocr: true };
  }

  return { ok: true, kind, buffer, text: extracted.text, ocr: false };
}
