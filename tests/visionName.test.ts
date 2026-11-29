import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";

vi.mock("@/lib/extractNameFromPdfVision", () => ({ extractNameFromPdfVision: vi.fn() }));

import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import { applyVisionName, mergeVisionName } from "@/lib/screening/visionName";

const vision = vi.mocked(extractNameFromPdfVision);
const withName = (candidateName: string) => ({ candidateName }) as unknown as ResumeAnalysis;
const pdfBytes = Buffer.from("pdf");

beforeEach(() => {
  vi.resetAllMocks();
});

describe("mergeVisionName", () => {
  it("takes the vision name when it has more name parts", () => {
    expect(mergeVisionName(withName("Jane"), " Jane Marie Doe ").candidateName).toBe("Jane Marie Doe");
    expect(mergeVisionName(withName(""), "Jane Doe").candidateName).toBe("Jane Doe");
  });

  it("keeps the extracted name when the vision name is not longer or is empty", () => {
    expect(mergeVisionName(withName("Jane Marie Doe"), "Jane Doe").candidateName).toBe("Jane Marie Doe");
    expect(mergeVisionName(withName("Jane Doe"), "Janet Roe").candidateName).toBe("Jane Doe");
    expect(mergeVisionName(withName("Jane Doe"), "   ").candidateName).toBe("Jane Doe");
  });

  it("returns a new object and leaves the input untouched", () => {
    const original = withName("Jane");
    const merged = mergeVisionName(original, "Jane Doe");
    expect(merged).not.toBe(original);
    expect(original.candidateName).toBe("Jane");
  });
});

describe("applyVisionName", () => {
  it("reads the heading of a text-layer PDF and merges it", async () => {
    vision.mockResolvedValue("Jane Marie Doe");
    const out = await applyVisionName(
      { kind: "pdf", ocr: false, buffer: pdfBytes },
      withName("Jane"),
    );
    expect(vision).toHaveBeenCalledWith(pdfBytes);
    expect(out.candidateName).toBe("Jane Marie Doe");
  });

  it.each([
    ["a .docx file", { kind: "docx" as const, ocr: false, buffer: pdfBytes }],
    ["an OCR'd PDF", { kind: "pdf" as const, ocr: true, buffer: pdfBytes }],
    ["a stored resume (no bytes)", { kind: "pdf" as const, ocr: false, buffer: null }],
  ])("skips the vision call for %s", async (_label, loaded) => {
    const analysis = withName("Jane");
    expect(await applyVisionName(loaded, analysis)).toBe(analysis);
    expect(vision).not.toHaveBeenCalled();
  });
});
