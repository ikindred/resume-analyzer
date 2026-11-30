import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/records/jobs", () => ({ createJob: vi.fn() }));

import { POST } from "@/app/api/jobs/route";
import { getPool } from "@/lib/db";
import { createJob } from "@/lib/records/jobs";
import { fakePool } from "./helpers/fakeDb";

const post = (body: unknown): Request =>
  new Request("http://localhost/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const body = {
  title: "Senior Full-Stack Developer",
  jobDescription: "We need a dev",
  criteria: { mustHaveSkills: ["React"], maxCompanies: 4 },
  requirements: [
    { kind: "must", label: "React", weight: 3 },
    { kind: "yoe", label: "At least 5 years of experience", weight: 2, minValue: 5 },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(getPool).mockReturnValue(fakePool().pool);
});

describe("POST /api/jobs", () => {
  it("creates the job with the edited weights and keeps the facts gates", async () => {
    vi.mocked(createJob).mockResolvedValue({ id: "job-1", embedded: true });
    const res = await POST(post(body));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ jobId: "job-1", embedded: true });

    const input = vi.mocked(createJob).mock.calls[0][1];
    expect(input.requirements).toEqual([
      { kind: "must", label: "React", weight: 3, minValue: null },
      { kind: "yoe", label: "At least 5 years of experience", weight: 2, minValue: 5 },
    ]);
    expect(input.criteria.maxCompanies).toBe(4);
    expect(input.title).toBe("Senior Full-Stack Developer");
  });

  it("400s without requirements and never touches the database", async () => {
    const res = await POST(post({ ...body, requirements: [] }));
    expect(res.status).toBe(400);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("400s on a protected-trait requirement (RA 10911)", async () => {
    const res = await POST(post({ ...body, requirements: [{ kind: "must", label: "Under 35 years old", weight: 3 }] }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("RA 10911");
  });

  it("400s on a body that is not JSON", async () => {
    const res = await POST(new Request("http://localhost/api/jobs", { method: "POST", body: "nope" }));
    expect(res.status).toBe(400);
  });

  it("500s without leaking the error when the save fails", async () => {
    vi.mocked(createJob).mockRejectedValue(new Error("connection refused"));
    const res = await POST(post(body));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection refused");
  });
});
