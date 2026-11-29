import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";

vi.mock("@/lib/ingest/readResume", () => ({ readResume: vi.fn() }));
vi.mock("@/lib/analyzeResume", () => ({ analyzeResume: vi.fn() }));

import { POST } from "@/app/api/rank/route";
import { analyzeResume } from "@/lib/analyzeResume";
import { readResume } from "@/lib/ingest/readResume";
import type { RankApiResponse } from "@/lib/rankResult";

const read = vi.mocked(readResume);
const analyze = vi.mocked(analyzeResume);

/** rankScore = fitScore * 10 when there are no criteria ratings. */
const fakeAnalysis = (fitScore: number) =>
  ({ assessment: { fitScore }, criteriaRatings: [] }) as unknown as ResumeAnalysis;

const names = (n: number) => Array.from({ length: n }, (_, i) => `r${i}.pdf`);

function makeRequest(fileNames: string[]): Request {
  const form = new FormData();
  for (const name of fileNames) {
    form.append("files", new File(["x"], name, { type: "application/pdf" }));
  }
  return new Request("http://localhost/api/rank", { method: "POST", body: form });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  delete process.env.SCREENING_CONCURRENCY;
  read.mockImplementation(async (file) => ({
    ok: true,
    kind: "pdf",
    buffer: Buffer.from("x"),
    text: file.name,
    ocr: false,
  }));
  analyze.mockResolvedValue(fakeAnalysis(5));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/rank — limits", () => {
  it("400s with no files", async () => {
    const res = await POST(makeRequest([]));
    expect(res.status).toBe(400);
  });

  it("accepts 25 files and rejects 26 before reading any", async () => {
    const ok = await POST(makeRequest(names(25)));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as RankApiResponse).candidates).toHaveLength(25);

    read.mockClear();
    const tooMany = await POST(makeRequest(names(26)));
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: string }).error).toContain("at most 25");
    expect(read).not.toHaveBeenCalled();
  });
});

describe("POST /api/rank — concurrency", () => {
  async function peakInFlight(): Promise<number> {
    let inFlight = 0;
    let peak = 0;
    analyze.mockImplementation(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await sleep(15);
      inFlight -= 1;
      return fakeAnalysis(5);
    });
    const res = await POST(makeRequest(names(10)));
    expect(res.status).toBe(200);
    return peak;
  }

  it("runs files in parallel but never above SCREENING_CONCURRENCY", async () => {
    process.env.SCREENING_CONCURRENCY = "3";
    const peak = await peakInFlight();
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("defaults to 4 at a time", async () => {
    const peak = await peakInFlight();
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe("POST /api/rank — results", () => {
  it("ranks by score and breaks ties by upload order, whatever finishes first", async () => {
    const fit: Record<string, number> = {
      "a.pdf": 5,
      "b.pdf": 9,
      "c.pdf": 5,
      "d.pdf": 2,
    };
    const delay: Record<string, number> = {
      "a.pdf": 40,
      "b.pdf": 30,
      "c.pdf": 10,
      "d.pdf": 1,
    };
    analyze.mockImplementation(async (text) => {
      await sleep(delay[text]);
      return fakeAnalysis(fit[text]);
    });

    const res = await POST(makeRequest(["a.pdf", "b.pdf", "c.pdf", "d.pdf"]));
    const body = (await res.json()) as RankApiResponse;
    expect(body.candidates.map((c) => [c.rank, c.fileName])).toEqual([
      [1, "b.pdf"],
      [2, "a.pdf"],
      [3, "c.pdf"],
      [4, "d.pdf"],
    ]);
    expect(body.failed).toEqual([]);
  });

  it("isolates per-file failures instead of failing the batch", async () => {
    read.mockImplementation(async (file) => {
      if (file.name === "bad.pdf") {
        return { ok: false, status: 400, error: "Invalid file type." };
      }
      if (file.name === "throw.pdf") throw new Error("pdf exploded");
      return {
        ok: true,
        kind: "pdf",
        buffer: Buffer.from("x"),
        text: file.name,
        ocr: false,
      };
    });
    analyze.mockImplementation(async (text) => {
      if (text === "boom.pdf") throw new Error("model exploded");
      return fakeAnalysis(7);
    });

    const res = await POST(
      makeRequest(["ok.pdf", "bad.pdf", "throw.pdf", "boom.pdf"]),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RankApiResponse;
    expect(body.candidates.map((c) => c.fileName)).toEqual(["ok.pdf"]);
    expect(body.failed).toEqual([
      { fileName: "bad.pdf", error: "Invalid file type." },
      { fileName: "throw.pdf", error: "pdf exploded" },
      { fileName: "boom.pdf", error: "model exploded" },
    ]);
  });

  it("feeds OCR text from readResume into the analysis (scanned PDFs rank)", async () => {
    read.mockImplementation(async (file) => ({
      ok: true,
      kind: "pdf",
      buffer: Buffer.from("x"),
      text: file.name === "scan.pdf" ? "OCR TEXT" : "plain text",
      ocr: file.name === "scan.pdf",
    }));

    const res = await POST(makeRequest(["scan.pdf", "text.pdf"]));
    const body = (await res.json()) as RankApiResponse;
    expect(body.candidates).toHaveLength(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect(analyze).toHaveBeenCalledWith(
      "OCR TEXT",
      expect.anything(),
      expect.objectContaining({ fileName: "scan.pdf" }),
    );
  });
});
