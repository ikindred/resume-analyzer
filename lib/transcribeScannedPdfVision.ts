import { createCanvas, loadImage } from "@napi-rs/canvas";
import { getDocumentProxy, renderPageAsImage } from "unpdf";
import type { ModelSelection } from "@/lib/llm/providers";
import { invokeText, type UserContent } from "@/lib/llm/structured";

const OCR_SELECTION: ModelSelection = { provider: "openai", model: "gpt-4o" };
const OCR_MAX_TOKENS = 16000;
/** Avoid oversized payloads / runaway cost on very long PDFs. */
const MAX_PAGES = 25;

type ImagePart = Extract<Exclude<UserContent, string>[number], { type: "image_url" }>;

/**
 * Renders every page to JPEG and asks one vision call to transcribe the resume.
 * Returns null on failure (caller shows 400).
 */
export async function transcribeScannedPdfVision(
  pdfBuffer: Buffer,
): Promise<string | null> {
  try {
    if (!process.env.OPENAI_API_KEY?.trim()) {
      return null;
    }

    const pdf = await getDocumentProxy(new Uint8Array(pdfBuffer));
    const numPages = Math.min(pdf.numPages, MAX_PAGES);

    const imageParts: ImagePart[] = [];
    for (let page = 1; page <= numPages; page++) {
      const pngBytes = await renderPageAsImage(new Uint8Array(pdfBuffer), page, {
        canvasImport: () => import("@napi-rs/canvas"),
        scale: 1.5,
      });
      const img = await loadImage(new Uint8Array(pngBytes));
      const canvas = createCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const jpegBytes = canvas.toBuffer("image/jpeg", 85);
      const base64 = jpegBytes.toString("base64");
      imageParts.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${base64}`, detail: "high" },
      });
    }

    // Full OCR fallback: ~1020 tokens/page at detail:high (~$0.001/page)
    // Only runs for image-only PDFs (text layer < 500 chars, see classifyResumeText)
    const { text } = await invokeText({
      system:
        "You are a resume transcriber. Extract all text content from this resume image exactly as written. Preserve section headings, bullet points, and structure.",
      user: [
        {
          type: "text",
          text: `These ${numPages} image(s) are resume pages in order (page 1 first). Transcribe all visible text.`,
        },
        ...imageParts,
      ],
      ctx: { operation: "ocr", selection: OCR_SELECTION, maxTokens: OCR_MAX_TOKENS },
    });

    return text.length ? text : null;
  } catch (err) {
    console.error("[transcribeScannedPdfVision]", err);
    return null;
  }
}
