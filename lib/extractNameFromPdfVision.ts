import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderPageAsImage } from "unpdf";
import type { ModelSelection } from "@/lib/llm/providers";
import { invokeText } from "@/lib/llm/structured";

const VISION_NAME_SELECTION: ModelSelection = { provider: "openai", model: "gpt-4o" };
const MAX_TOKENS = 128;

/**
 * Rasterizes page 1 of a PDF and asks a vision model for the heading name.
 * On any failure returns "" so callers can fall back to text-based extraction.
 */
export async function extractNameFromPdfVision(
  pdfBuffer: Buffer,
): Promise<string> {
  try {
    const pngBytes = await renderPageAsImage(new Uint8Array(pdfBuffer), 1, {
      canvasImport: () => import("@napi-rs/canvas"),
      scale: 1.25,
    });
    const img = await loadImage(new Uint8Array(pngBytes));
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const jpegBytes = canvas.toBuffer("image/jpeg", 85);
    const base64 = jpegBytes.toString("base64");

    if (!process.env.OPENAI_API_KEY?.trim()) {
      return "";
    }

    // Vision name extraction: ~85 tokens at detail:low (~$0.000085/call)
    // Runs once per upload. Falls back to text extraction on failure.
    const { text } = await invokeText({
      system: "You extract candidate names from resume images.",
      user: [
        {
          type: "text",
          text: "What is the candidate's full name exactly as printed in the largest heading on this page? Return only the full name, nothing else. Include all name parts — given name, middle name, and surname.",
        },
        {
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${base64}`, detail: "low" },
        },
      ],
      ctx: {
        operation: "name_vision",
        selection: VISION_NAME_SELECTION,
        maxTokens: MAX_TOKENS,
      },
    });

    return text;
  } catch (err) {
    console.error("[extractNameFromPdfVision]", err);
    return "";
  }
}
