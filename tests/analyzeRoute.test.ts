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

import { POST } from "@/app/api/analyze/route";
import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import { readResume } from "@/lib/ingest/readResume";
import { getRecordsPool, persistResume } from "@/lib/records/ingest";
import { analyzeResume } from "@/lib/screening/analyzeResumeText";

const read = vi.mocked(readResume);
const visionName = vi.mocked(extractNameFromPdfVision);
const analyze = vi.mocked(analyzeResume);
const persist = vi.mocked(persistResume);
const getPool = vi.mocked(getRecordsPool);

const fullAnalysis = () =>
  ({
    candidateName: "Jane",
    contactInfo: { email: "jane@example.com", phone: "+63 917 123 4567", location: "Manila" },
    criteriaRatings: [],
    assessment: { fitScore: 5 },
  }) as unknown as ResumeAnalysis;

function makeRequest(consent: boolean): Request {
  const form = new FormData();
  form.append("file", new File(["x"], "jane.pdf", { type: "application/pdf" }));
  if (consent) form.append("consent", "true");
  return new Request("http://localhost/api/analyze", { method: "POST", body: form });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  read.mockResolvedValue({
    ok: true,
    kind: "pdf",
    buffer: Buffer.from("x"),
    text: "resume text",
    ocr: false,
  });
  visionName.mockResolvedValue("");
  analyze.mockResolvedValue(fullAnalysis());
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

describe("POST /api/analyze — consent and records", () => {
  it("400s without consent before reading the file", async () => {
    const res = await POST(makeRequest(false));
    expect(res.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it("persists the full analysis but returns blank contact details", async () => {
    const res = await POST(makeRequest(true));
    const body = (await res.json()) as {
      analysis: ResumeAnalysis;
      record: { persisted: boolean };
    };

    expect(res.status).toBe(200);
    expect(persist.mock.calls[0][1].analysis.contactInfo.email).toBe("jane@example.com");
    expect(body.analysis.contactInfo).toEqual({ email: "", phone: "", location: "" });
    expect(body.record.persisted).toBe(true);
  });

  it("stores the name after the vision-name merge, so it matches what the recruiter sees", async () => {
    visionName.mockResolvedValue("Jane Marie Doe");

    const res = await POST(makeRequest(true));
    const body = (await res.json()) as { analysis: ResumeAnalysis };

    expect(body.analysis.candidateName).toBe("Jane Marie Doe");
    expect(persist.mock.calls[0][1].analysis.candidateName).toBe("Jane Marie Doe");
  });

  it("still returns the analysis when the record could not be saved", async () => {
    persist.mockResolvedValue({ persisted: false, error: "Database is not configured." });
    const res = await POST(makeRequest(true));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { record: unknown }).record).toEqual({
      persisted: false,
      error: "Database is not configured.",
    });
  });
});
