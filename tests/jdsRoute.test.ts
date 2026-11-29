import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, saveRequirements } = vi.hoisted(() => ({ query: vi.fn(), saveRequirements: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));
vi.mock("@/lib/rag/jobRequirements", () => ({ saveJobRequirements: saveRequirements }));

import { POST } from "@/app/api/jds/route";

const post = (body: unknown) =>
  POST(
    new Request("http://localhost/api/jds", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  query.mockResolvedValue({ rows: [{ id: "job-1" }] });
  saveRequirements.mockResolvedValue({ requirements: 2, embedded: true });
});

describe("POST /api/jds", () => {
  it("saves the job, explodes its criteria into requirements and returns the id", async () => {
    const res = await post({
      title: "Frontend",
      jobDescription: "We need React",
      criteria: { mustHaveSkills: ["React"], minYearsExperience: 3 },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "job-1" });
    expect(saveRequirements).toHaveBeenCalledTimes(1);
    const [, jobId, criteria] = saveRequirements.mock.calls[0];
    expect(jobId).toBe("job-1");
    expect(criteria).toMatchObject({ mustHaveSkills: ["React"], minYearsExperience: 3 });
  });

  it("still saves the job when requirement rows fail", async () => {
    saveRequirements.mockRejectedValue(new Error("db hiccup"));

    const res = await post({ jobDescription: "We need React", criteria: {} });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "job-1" });
    expect(console.error).toHaveBeenCalledWith("[jds][post] requirements failed", expect.any(Error));
  });

  it("rejects a missing job description without touching the database", async () => {
    const res = await post({ criteria: {} });

    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
    expect(saveRequirements).not.toHaveBeenCalled();
  });
});
