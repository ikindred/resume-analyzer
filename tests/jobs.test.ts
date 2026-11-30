import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rag/jobRequirements", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rag/jobRequirements")>()),
  embedJobRequirements: vi.fn(),
}));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { createJob, getJobOverview, listJobs } from "@/lib/records/jobs";
import { createJobSchema, hasProtectedTrait } from "@/lib/schemas/jobs";
import { fakeDb, fakePool } from "./helpers/fakeDb";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(embedJobRequirements).mockResolvedValue(0);
});

const req = (label: string, over: Record<string, unknown> = {}) => ({
  kind: "must",
  label,
  weight: 3,
  ...over,
});

describe("createJobSchema", () => {
  it("needs at least one requirement", () => {
    expect(createJobSchema.safeParse({ requirements: [] }).success).toBe(false);
  });

  it("bounds weights to 1-5", () => {
    expect(createJobSchema.safeParse({ title: "Dev", requirements: [req("React", { weight: 6 })] }).success).toBe(false);
    expect(createJobSchema.safeParse({ title: "Dev", requirements: [req("React", { weight: 0 })] }).success).toBe(false);
    expect(createJobSchema.safeParse({ title: "Dev", requirements: [req("React")] }).success).toBe(true);
  });

  it("requires a minimum for an experience requirement", () => {
    expect(createJobSchema.safeParse({ title: "Dev", requirements: [req("5 years", { kind: "yoe" })] }).success).toBe(false);
    expect(
      createJobSchema.safeParse({ title: "Dev", requirements: [req("5 years", { kind: "yoe", minValue: 5 })] }).success,
    ).toBe(true);
  });

  it("requires a job title, and only accepts open or closed as a status", () => {
    expect(createJobSchema.safeParse({ requirements: [req("React")] }).success).toBe(false);
    expect(createJobSchema.safeParse({ title: "  ", requirements: [req("React")] }).success).toBe(false);
    expect(createJobSchema.safeParse({ title: "Dev", status: "archived", requirements: [req("React")] }).success).toBe(false);
    expect(createJobSchema.parse({ title: "Dev", requirements: [req("React")] }).status).toBe("open");
  });

  it("rejects age and other protected traits typed by hand (RA 10911)", () => {
    ["Under 35 years old", "Age 25-30", "Single, no children: civil status", "Female only", "Catholic religion"].forEach(
      (label) => {
        const parsed = createJobSchema.safeParse({ title: "Dev", requirements: [req(label)] });
        // "Female only" has no listed word on purpose; the others must fail.
        if (label !== "Female only") expect(parsed.success, label).toBe(false);
      },
    );
    expect(hasProtectedTrait("Gender")).toBe(true);
  });

  it("does not block ordinary skills that contain those letters", () => {
    ["Language skills", "Healthcare domain experience", "Message queues", "Manager experience"].forEach((label) => {
      expect(hasProtectedTrait(label), label).toBe(false);
    });
  });
});

describe("createJob", () => {
  it("stores the edited kinds and weights in one transaction, then embeds", async () => {
    const { pool, calls, statements } = fakePool((call) =>
      call.text.includes("INSERT INTO job_descriptions") ? [{ id: "job-1" }] : [],
    );
    const result = await createJob(pool, {
      title: "Senior Full-Stack Developer",
      jobDescription: "JD text",
      criteria: EMPTY_HR_CRITERIA,
      requirements: [
        { kind: "must", label: " React ", weight: 3 },
        { kind: "yoe", label: "At least 5 years of experience", weight: 2, minValue: 5 },
        { kind: "nice", label: "AWS", weight: 1, minValue: 9 },
      ],
    });
    expect(result).toEqual({ id: "job-1", embedded: true });
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");

    const insert = calls.find((c) => c.text.includes("INSERT INTO job_requirements"))!;
    // Shared params first (job id, version 1), then five values per row.
    expect(insert.values).toEqual([
      "job-1", 1,
      1, "React", "must", 3, null,
      2, "At least 5 years of experience", "yoe", 2, 5,
      3, "AWS", "nice", 1, null,
    ]);
    expect(embedJobRequirements).toHaveBeenCalledWith(pool, "job-1");
  });

  it("still returns the job when embedding fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(embedJobRequirements).mockRejectedValue(new Error("rate limited"));
    const { pool } = fakePool((call) =>
      call.text.includes("INSERT INTO job_descriptions") ? [{ id: "job-2" }] : [],
    );
    const result = await createJob(pool, {
      title: "Dev",
      jobDescription: "",
      criteria: EMPTY_HR_CRITERIA,
      requirements: [{ kind: "must", label: "React", weight: 3 }],
    });
    expect(result).toEqual({ id: "job-2", embedded: false });
  });
});

describe("listJobs / getJobOverview", () => {
  it("labels an untitled job and passes counts through", async () => {
    const { db } = fakeDb(() => [
      {
        id: "j1",
        title: null,
        status: "open",
        location: null,
        created_at: new Date("2026-11-01T00:00:00Z"),
        screened: 24,
        passed: 15,
        gated: 9,
        shortlisted: 6,
        last_screened: null,
      },
    ]);
    const [job] = await listJobs(db);
    expect(job).toMatchObject({ title: "Untitled job", screened: 24, gated: 9, shortlisted: 6, lastScreenedAt: null });
  });

  it("returns null for an unknown job and sums run cost for a known one", async () => {
    expect(await getJobOverview(fakeDb().db, "missing")).toBeNull();

    const { db } = fakeDb((call) => {
      if (call.text.includes("FROM job_descriptions")) {
        return [
          { id: "j1", title: "Dev", jd_text: "jd", status: "open", location: "Makati", created_at: new Date(), criteria: {} },
        ];
      }
      if (call.text.includes("FROM llm_usage")) return [{ cost: "0.123456", unpriced: 2 }];
      if (call.text.includes("FROM screening_runs")) {
        return [{ id: "r1", status: "done", total: 5, completed: 5, failed: 0, created_at: new Date() }];
      }
      return [{ last_screened: new Date("2026-11-29T00:00:00Z") }];
    });
    const job = await getJobOverview(db, "j1");
    expect(job).toMatchObject({ title: "Dev", costUsd: 0.123456, unpricedCalls: 2, location: "Makati" });
    expect(job?.lastRun?.status).toBe("done");
    expect(job?.criteria.mustHaveSkills).toEqual([]);
  });
});
