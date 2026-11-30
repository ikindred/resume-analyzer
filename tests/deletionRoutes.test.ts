import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn(() => ({})) }));
vi.mock("@/lib/records/deletion", () => ({
  deleteCandidate: vi.fn(),
  deleteResume: vi.fn(),
  getDeletePreview: vi.fn(),
}));

import { DELETE as deleteCandidateRoute } from "@/app/api/candidates/[id]/route";
import { GET as previewRoute } from "@/app/api/candidates/[id]/delete-preview/route";
import { DELETE as deleteResumeRoute } from "@/app/api/resumes/[id]/route";
import { deleteCandidate, deleteResume, getDeletePreview } from "@/lib/records/deletion";

const ID = "11111111-1111-4111-8111-111111111111";
const ctx = { params: { id: ID } };
const bad = { params: { id: "nope" } };
const request = (method: string) => new Request(`http://localhost/api/x/${ID}`, { method });
const COUNTS = { resumes: 1, chunks: 7, applications: 1, scores: 7, questions: 2 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("DELETE /api/candidates/:id", () => {
  it("deletes and returns the counts", async () => {
    vi.mocked(deleteCandidate).mockResolvedValue({ ok: true, counts: COUNTS });
    const res = await deleteCandidateRoute(request("DELETE"), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, counts: COUNTS });
  });

  it("400s a malformed id, 404s an unknown candidate and 500s without leaking the error", async () => {
    expect((await deleteCandidateRoute(request("DELETE"), bad)).status).toBe(400);
    expect(deleteCandidate).not.toHaveBeenCalled();

    vi.mocked(deleteCandidate).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await deleteCandidateRoute(request("DELETE"), ctx)).status).toBe(404);

    vi.mocked(deleteCandidate).mockRejectedValue(new Error("connection refused"));
    const res = await deleteCandidateRoute(request("DELETE"), ctx);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection refused");
  });
});

describe("GET /api/candidates/:id/delete-preview", () => {
  it("returns what would be deleted, uncached", async () => {
    const preview = { name: "Jane Doe", resumes: [], applications: 2, jobs: ["Senior Dev"] };
    vi.mocked(getDeletePreview).mockResolvedValue(preview);
    const res = await previewRoute(request("GET"), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ preview });
  });

  it("400s a malformed id and 404s an unknown candidate", async () => {
    expect((await previewRoute(request("GET"), bad)).status).toBe(400);
    vi.mocked(getDeletePreview).mockResolvedValue(null);
    expect((await previewRoute(request("GET"), ctx)).status).toBe(404);
  });
});

describe("DELETE /api/resumes/:id", () => {
  it("deletes the resume only", async () => {
    vi.mocked(deleteResume).mockResolvedValue({ ok: true, counts: COUNTS });
    const res = await deleteResumeRoute(request("DELETE"), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true, counts: COUNTS });
    expect(deleteCandidate).not.toHaveBeenCalled();
  });

  it("400s a malformed id, 404s an unknown resume and 500s on failure", async () => {
    expect((await deleteResumeRoute(request("DELETE"), bad)).status).toBe(400);
    vi.mocked(deleteResume).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await deleteResumeRoute(request("DELETE"), ctx)).status).toBe(404);
    vi.mocked(deleteResume).mockRejectedValue(new Error("boom"));
    expect((await deleteResumeRoute(request("DELETE"), ctx)).status).toBe(500);
  });
});
