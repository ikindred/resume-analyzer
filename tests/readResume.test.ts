import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/extractResumeText", () => ({ extractResumeText: vi.fn() }));
vi.mock("@/lib/transcribeScannedPdfVision", () => ({
  transcribeScannedPdfVision: vi.fn(),
}));

import { extractResumeText } from "@/lib/extractResumeText";
import { MAX_RESUME_BYTES } from "@/lib/ingest/limits";
import { readResume } from "@/lib/ingest/readResume";
import { transcribeScannedPdfVision } from "@/lib/transcribeScannedPdfVision";

const extract = vi.mocked(extractResumeText);
const ocr = vi.mocked(transcribeScannedPdfVision);

const pdf = (name = "cv.pdf") =>
  new File([new Uint8Array([1, 2, 3])], name, { type: "application/pdf" });
const docx = (name = "cv.docx") => new File([new Uint8Array([1, 2, 3])], name);

beforeEach(() => {
  vi.resetAllMocks();
});

describe("readResume validation", () => {
  it("rejects unsupported file types without extracting", async () => {
    const file = new File(["x"], "cv.doc", { type: "application/msword" });
    const r = await readResume(file);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(extract).not.toHaveBeenCalled();
  });

  it("rejects files over 5MB with 413", async () => {
    const big = new File([new Uint8Array(MAX_RESUME_BYTES + 1)], "big.pdf", {
      type: "application/pdf",
    });
    const r = await readResume(big);
    expect(r).toEqual({
      ok: false,
      status: 413,
      error: "File is too large. Maximum size is 5MB.",
    });
    expect(extract).not.toHaveBeenCalled();
  });

  it.each([
    ["password_pdf", "password-protected"],
    ["empty_pdf", "may be empty, scanned, or image-only"],
    ["bad_docx", "corrupted or not a valid .docx"],
    ["empty_docx", "may be empty"],
  ] as const)("maps extract error %s to a 400", async (kind, fragment) => {
    extract.mockResolvedValue({ error: { kind } });
    const r = await readResume(pdf());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.error).toContain(fragment);
    }
  });

  it("lets unexpected extraction failures propagate", async () => {
    extract.mockRejectedValue(new Error("pdf exploded"));
    await expect(readResume(pdf())).rejects.toThrow("pdf exploded");
  });
});

describe("readResume extraction", () => {
  it("returns text-layer PDFs without OCR and asks extract to preserve empty PDFs", async () => {
    extract.mockResolvedValue({ text: "x".repeat(600), pdfTextKind: "full-text" });
    const r = await readResume(pdf());
    expect(r).toMatchObject({ ok: true, kind: "pdf", ocr: false });
    expect(ocr).not.toHaveBeenCalled();
    expect(extract).toHaveBeenCalledWith("pdf", expect.any(Buffer), {
      preserveEmptyPdfForOcr: true,
    });
  });

  it("reads .docx without OCR or empty-PDF preservation", async () => {
    extract.mockResolvedValue({ text: "hello" });
    const r = await readResume(docx());
    expect(r).toMatchObject({ ok: true, kind: "docx", text: "hello", ocr: false });
    expect(extract).toHaveBeenCalledWith("docx", expect.any(Buffer), {
      preserveEmptyPdfForOcr: false,
    });
    expect(ocr).not.toHaveBeenCalled();
  });

  it("falls back to OCR for image-only PDFs", async () => {
    extract.mockResolvedValue({ text: "", pdfTextKind: "image-only" });
    ocr.mockResolvedValue(`  ${"y".repeat(150)}  `);
    const r = await readResume(pdf("scan.pdf"));
    expect(r).toMatchObject({ ok: true, ocr: true, text: "y".repeat(150) });
    expect(ocr).toHaveBeenCalledTimes(1);
  });

  it.each([null, "", "too short"])(
    "uses a short real text layer when OCR returns %j",
    async (ocrResult) => {
      const layer = "z".repeat(300);
      extract.mockResolvedValue({ text: `  ${layer}  `, pdfTextKind: "image-only" });
      ocr.mockResolvedValue(ocrResult);
      const r = await readResume(pdf("short-layer.pdf"));
      expect(r).toMatchObject({ ok: true, ocr: false, text: layer });
    },
  );

  it("prefers OCR over a short text layer when OCR succeeds", async () => {
    extract.mockResolvedValue({ text: "z".repeat(300), pdfTextKind: "image-only" });
    ocr.mockResolvedValue("y".repeat(200));
    const r = await readResume(pdf("short-layer.pdf"));
    expect(r).toMatchObject({ ok: true, ocr: true, text: "y".repeat(200) });
  });

  it("still fails when OCR fails and the text layer is itself too short", async () => {
    extract.mockResolvedValue({ text: "z".repeat(50), pdfTextKind: "image-only" });
    ocr.mockResolvedValue(null);
    const r = await readResume(pdf("junk-layer.pdf"));
    expect(r).toMatchObject({ ok: false, status: 400 });
  });

  it.each([null, "", "too short"])(
    "fails when OCR returns %j",
    async (ocrResult) => {
      extract.mockResolvedValue({ text: "", pdfTextKind: "image-only" });
      ocr.mockResolvedValue(ocrResult);
      const r = await readResume(pdf("scan.pdf"));
      expect(r).toMatchObject({ ok: false, status: 400 });
      if (!r.ok) expect(r.error).toContain("text-based PDF or a clearer scan");
    },
  );
});
