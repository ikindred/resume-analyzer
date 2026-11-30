import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn(() => ({})) }));
vi.mock("@/lib/records/jobs", () => ({
  createJob: vi.fn(),
  deleteJob: vi.fn(),
  getJobDetail: vi.fn(),
  listJobs: vi.fn(),
  updateJob: vi.fn(),
}));
vi.mock("@/lib/screening/rescore", () => ({ startRescoreRun: vi.fn() }));

import { DELETE, GET as getOne, PATCH } from "@/app/api/jobs/[id]/route";
import { POST as rescore } from "@/app/api/jobs/[id]/rescore/route";
import { GET as list } from "@/app/api/jobs/route";
import { deleteJob, getJobDetail, listJobs, updateJob } from "@/lib/records/jobs";
import { startRescoreRun } from "@/lib/screening/rescore";

const JOB = "11111111-1111-4111-8111-111111111111";
const ctx = { params: { id: JOB } };

const json = (method: string, body?: unknown, raw?: string) =>
  new Request(`http://localhost/api/jobs/${JOB}`, {
    method,
    headers: { "content-type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/jobs", () => {
  const jobs = [
    { id: "a", status: "open" },
    { id: "b", status: "closed" },
    { id: "c", status: "archived" },
  ];

  it("lists every status, or only the one asked for", async () => {
    vi.mocked(listJobs).mockResolvedValue(jobs as never);
    const all = await list(new Request("http://localhost/api/jobs"));
    expect(((await all.json()) as { items: unknown[] }).items).toHaveLength(3);

    const archived = await list(new Request("http://localhost/api/jobs?status=archived"));
    expect(((await archived.json()) as { items: Array<{ id: string }> }).items.map((j) => j.id)).toEqual(["c"]);
  });

  it("400s on an unknown status", async () => {
    expect((await list(new Request("http://localhost/api/jobs?status=deleted"))).status).toBe(400);
  });
});

describe("/api/jobs/:id", () => {
  it("GET 404s on a malformed or unknown id and returns the job otherwise", async () => {
    expect((await getOne(json("GET"), { params: { id: "nope" } })).status).toBe(404);
    vi.mocked(getJobDetail).mockResolvedValue(null);
    expect((await getOne(json("GET"), ctx)).status).toBe(404);

    vi.mocked(getJobDetail).mockResolvedValue({ id: JOB, title: "Dev" } as never);
    const res = await getOne(json("GET"), ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("PATCH passes only the given fields and reports the version", async () => {
    vi.mocked(updateJob).mockResolvedValue({ ok: true, requirementsVersion: 3, bumped: true, embedded: true });

    const res = await PATCH(
      json("PATCH", { status: "open", requirements: [{ kind: "must", label: "React", weight: 4 }] }),
      ctx,
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ requirementsVersion: 3, bumped: true, embedded: true });
    const patch = vi.mocked(updateJob).mock.calls[0][2];
    expect(patch.status).toBe("open");
    expect(patch.title).toBeUndefined();
    expect(patch.criteria).toBeUndefined();
    expect(patch.requirements).toEqual([{ kind: "must", label: "React", weight: 4, minValue: null }]);
  });

  it("PATCH 400s on an empty body, junk, a protected trait or status archived", async () => {
    for (const body of [{}, { status: "archived" }, { requirements: [{ kind: "must", label: "Age 25-30", weight: 3 }] }]) {
      expect((await PATCH(json("PATCH", body), ctx)).status).toBe(400);
    }
    expect((await PATCH(json("PATCH", undefined, "nope"), ctx)).status).toBe(400);
    expect(updateJob).not.toHaveBeenCalled();
  });

  it("PATCH 404s an unknown job and 500s without leaking the error", async () => {
    vi.mocked(updateJob).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await PATCH(json("PATCH", { title: "x" }), ctx)).status).toBe(404);

    vi.mocked(updateJob).mockRejectedValue(new Error("connection refused"));
    const res = await PATCH(json("PATCH", { title: "x" }), ctx);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection refused");
  });

  it("DELETE answers archived or deleted, and 404 for an unknown job", async () => {
    vi.mocked(deleteJob).mockResolvedValueOnce({ ok: true, action: "archived" });
    expect(await (await DELETE(json("DELETE"), ctx)).json()).toEqual({ action: "archived" });

    vi.mocked(deleteJob).mockResolvedValueOnce({ ok: true, action: "deleted" });
    expect(await (await DELETE(json("DELETE"), ctx)).json()).toEqual({ action: "deleted" });

    vi.mocked(deleteJob).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await DELETE(json("DELETE"), ctx)).status).toBe(404);
    expect((await DELETE(json("DELETE"), { params: { id: "nope" } })).status).toBe(404);
  });
});

describe("POST /api/jobs/:id/rescore", () => {
  it("starts the re-score and answers 202 with the run to poll", async () => {
    vi.mocked(startRescoreRun).mockResolvedValue({ ok: true, runId: "run-1", jobId: JOB, total: 4 });

    const res = await rescore(json("POST"), ctx);

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ runId: "run-1", jobId: JOB, total: 4 });
    expect(vi.mocked(startRescoreRun).mock.calls[0][1]).toBe(JOB);
  });

  it("passes the model choice through and maps refusals to their status", async () => {
    vi.mocked(startRescoreRun).mockResolvedValue({ ok: false, status: 400, error: "No stale scores to refresh." });

    const res = await rescore(json("POST", { provider: "anthropic", model: "claude-haiku-5-5" }), ctx);

    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("No stale scores to refresh.");
    expect(vi.mocked(startRescoreRun).mock.calls[0][2]).toEqual({ provider: "anthropic", model: "claude-haiku-5-5" });
  });

  it("404s a malformed id and 400s a body that is not JSON", async () => {
    expect((await rescore(json("POST"), { params: { id: "nope" } })).status).toBe(404);
    expect((await rescore(json("POST", undefined, "{nope"), ctx)).status).toBe(400);
    expect(startRescoreRun).not.toHaveBeenCalled();
  });
});
