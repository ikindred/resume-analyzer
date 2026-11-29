import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";

vi.mock("@/lib/ingest/readResume", () => ({ readResume: vi.fn() }));
vi.mock("@/lib/extractNameFromPdfVision", () => ({ extractNameFromPdfVision: vi.fn() }));
vi.mock("@/lib/screening/analyzeResumeText", () => ({
  analyzeResume: vi.fn(),
  screenResume: vi.fn(),
}));
vi.mock("@/lib/records/ingest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/records/ingest")>()),
  getRecordsPool: vi.fn(),
  persistResume: vi.fn(),
}));

import { POST } from "@/app/api/rank/route";
import { analyzeResume, screenResume } from "@/lib/screening/analyzeResumeText";
import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import { readResume } from "@/lib/ingest/readResume";
import { getRecordsPool, persistResume } from "@/lib/records/ingest";
import type { RankApiResponse } from "@/lib/rankResult";

const read = vi.mocked(readResume);
const analyze = vi.mocked(analyzeResume);
const screen = vi.mocked(screenResume);
const persist = vi.mocked(persistResume);
const getPool = vi.mocked(getRecordsPool);
const visionName = vi.mocked(extractNameFromPdfVision);

/** rankScore = fitScore * 10 when there are no criteria ratings. */
const fakeAnalysis = (fitScore: number) =>
  ({
    assessment: { fitScore },
    criteriaRatings: [],
    contactInfo: { email: "jane@example.com", phone: "+63 917 123 4567", location: "Manila" },
  }) as unknown as ResumeAnalysis;

const names = (n: number) => Array.from({ length: n }, (_, i) => `r${i}.pdf`);

function makeRequest(fileNames: string[], consent: boolean = true): Request {
  const form = new FormData();
  for (const name of fileNames) {
    form.append("files", new File(["x"], name, { type: "application/pdf" }));
  }
  if (consent) form.append("consent", "true");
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
  visionName.mockResolvedValue("");
  getPool.mockReturnValue(null);
  persist.mockResolvedValue({
    persisted: true,
    candidateId: "cand-1",
    resumeId: "res-1",
    deduped: false,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/rank — consent and records", () => {
  it("400s without consent before reading any file", async () => {
    const res = await POST(makeRequest(["a.pdf"], false));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("agreed");
    expect(read).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it("persists the FULL analysis but returns contact details blanked", async () => {
    const res = await POST(makeRequest(["a.pdf"]));
    const body = (await res.json()) as RankApiResponse;

    expect(persist).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        fileName: "a.pdf",
        analysis: expect.objectContaining({
          contactInfo: expect.objectContaining({ email: "jane@example.com" }),
        }),
      }),
    );
    expect(body.candidates[0].analysis.contactInfo).toEqual({
      email: "",
      phone: "",
      location: "",
    });
    expect(body.candidates[0].record).toEqual({
      persisted: true,
      candidateId: "cand-1",
      resumeId: "res-1",
      deduped: false,
    });
  });

  it("merges the vision-read heading name, like /api/analyze, before persisting", async () => {
    analyze.mockResolvedValue({ ...fakeAnalysis(5), candidateName: "Jane" });
    visionName.mockResolvedValue("Jane Marie Doe");

    const res = await POST(makeRequest(["a.pdf"]));
    const body = (await res.json()) as RankApiResponse;

    expect(body.candidates[0].analysis.candidateName).toBe("Jane Marie Doe");
    expect(persist.mock.calls[0][1].analysis.candidateName).toBe("Jane Marie Doe");
  });

  it("does not read the PDF heading for OCR'd files", async () => {
    read.mockResolvedValue({
      ok: true,
      kind: "pdf",
      buffer: Buffer.from("x"),
      text: "ocr text",
      ocr: true,
    });
    await POST(makeRequest(["scan.pdf"]));
    expect(visionName).not.toHaveBeenCalled();
  });

  it("still ranks when the record could not be saved", async () => {
    persist.mockResolvedValue({ persisted: false, error: "Database is not configured." });
    const res = await POST(makeRequest(["a.pdf"]));
    expect(res.status).toBe(200);
    const body = (await res.json()) as RankApiResponse;
    expect(body.candidates).toHaveLength(1);
    expect(body.candidates[0].record).toEqual({
      persisted: false,
      error: "Database is not configured.",
    });
  });

  it("reuses a stored resume: no readResume, no extraction, screening only", async () => {
    const stored = {
      id: "res-9",
      candidate_id: "cand-9",
      file_name: "old.pdf",
      file_sha256: "abc",
      raw_text: "STORED TEXT",
      ocr: false,
      legacy: false,
      extracted: { candidateName: "Jane Doe", experience: [] },
      facts: { totalYears: 0, companyCount: 0, gaps: [], longestGapMonths: null },
    };
    getPool.mockReturnValue({
      query: vi.fn().mockResolvedValue({ rows: [stored] }),
    } as unknown as ReturnType<typeof getRecordsPool>);
    screen.mockResolvedValue(fakeAnalysis(8));

    const res = await POST(makeRequest(["again.pdf"]));
    const body = (await res.json()) as RankApiResponse;

    expect(res.status).toBe(200);
    expect(body.candidates).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    expect(screen).toHaveBeenCalledWith(
      expect.objectContaining({ candidateName: "Jane Doe" }),
      "STORED TEXT",
      expect.anything(),
      expect.objectContaining({ fileName: "again.pdf" }),
    );
  });
});

describe("POST /api/rank — limits", () => {
  it("400s with no files", async () => {
    const res = await POST(makeRequest([]));
    expect(res.status).toBe(400);
  });

  it("400s on a model outside the allowlist before reading any file", async () => {
    const form = new FormData();
    form.append("files", new File(["x"], "a.pdf", { type: "application/pdf" }));
    form.append("model", "not-a-model");
    form.append("consent", "true");
    const res = await POST(
      new Request("http://localhost/api/rank", { method: "POST", body: form }),
    );
    expect(res.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });

  it("forwards provider and model to the analysis", async () => {
    const form = new FormData();
    form.append("files", new File(["x"], "a.pdf", { type: "application/pdf" }));
    form.append("provider", "anthropic");
    form.append("model", "claude-haiku-5-5");
    form.append("consent", "true");
    const res = await POST(
      new Request("http://localhost/api/rank", { method: "POST", body: form }),
    );
    expect(res.status).toBe(200);
    expect(analyze).toHaveBeenCalledWith(
      "a.pdf",
      expect.anything(),
      expect.objectContaining({ provider: "anthropic", model: "claude-haiku-5-5" }),
    );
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
