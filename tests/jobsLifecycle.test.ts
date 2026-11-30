import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rag/jobRequirements", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rag/jobRequirements")>()),
  embedJobRequirements: vi.fn(),
}));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import { deleteJob, sameRequirements, updateJob } from "@/lib/records/jobs";
import { patchJobSchema } from "@/lib/schemas/jobs";
import { fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "11111111-1111-4111-8111-111111111111";

const row = (kind: string, label: string, weight: number, minValue: number | null = null) => ({
  kind,
  label,
  weight,
  minValue,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(embedJobRequirements).mockResolvedValue(0);
});

describe("sameRequirements", () => {
  const base = [
    { kind: "must" as const, label: "React", weight: 5, minValue: null },
    { kind: "nice" as const, label: "AWS", weight: 2, minValue: null },
  ];

  it("is true only for the same kind, label, weight and minimum in the same order", () => {
    expect(sameRequirements(base, base.map((r) => ({ ...r })))).toBe(true);
    expect(sameRequirements(base, [{ ...base[0], weight: 4 }, base[1]])).toBe(false);
    expect(sameRequirements(base, [{ ...base[0], label: "react" }, base[1]])).toBe(false);
    expect(sameRequirements(base, [base[1], base[0]])).toBe(false);
    expect(sameRequirements(base, [base[0]])).toBe(false);
    expect(
      sameRequirements([{ kind: "yoe", label: "5y", weight: 4, minValue: 5 }], [{ kind: "yoe", label: "5y", weight: 4, minValue: 6 }]),
    ).toBe(false);
  });
});

describe("patchJobSchema", () => {
  const req = { kind: "must", label: "React", weight: 3 };

  it("takes any subset of fields but not an empty patch", () => {
    expect(patchJobSchema.safeParse({}).success).toBe(false);
    expect(patchJobSchema.safeParse({ title: "New title" }).success).toBe(true);
    expect(patchJobSchema.safeParse({ location: null }).success).toBe(true);
    expect(patchJobSchema.safeParse({ status: "closed", requirements: [req] }).success).toBe(true);
  });

  it("never sets archived by hand: only DELETE archives", () => {
    expect(patchJobSchema.safeParse({ status: "archived" }).success).toBe(false);
  });

  it("still blocks protected traits (RA 10911) and an empty requirement list", () => {
    expect(patchJobSchema.safeParse({ requirements: [{ ...req, label: "Under 35 years old" }] }).success).toBe(false);
    expect(patchJobSchema.safeParse({ requirements: [] }).success).toBe(false);
    expect(patchJobSchema.safeParse({ title: "" }).success).toBe(false);
  });
});

describe("updateJob", () => {
  const head = (version: number, requirements = [row("must", "React", 5), row("nice", "AWS", 2)]): RowHandler =>
    (call) => (call.text.includes("FOR UPDATE OF j") ? [{ requirements_version: version, requirements }] : []);

  const submitted = [
    { kind: "must" as const, label: "React", weight: 5 },
    { kind: "nice" as const, label: "AWS", weight: 2 },
  ];

  it("changes nothing about the requirements when the submitted list is identical", async () => {
    const { pool, calls, statements } = fakePool(head(2));

    const result = await updateJob(pool, JOB, { title: "Senior Dev", requirements: submitted });

    expect(result).toEqual({ ok: true, requirementsVersion: 2, bumped: false, embedded: true });
    expect(calls.some((c) => c.text.includes("INSERT INTO job_requirements"))).toBe(false);
    const update = calls.find((c) => c.text.startsWith("UPDATE job_descriptions"))!;
    expect(update.text).not.toContain("requirements_version");
    expect(update.text).toContain("title = $2");
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");
    expect(embedJobRequirements).not.toHaveBeenCalled();
  });

  it("bumps the version and inserts the new rows next to the old ones when weights change", async () => {
    const { pool, calls } = fakePool(head(2));

    const result = await updateJob(pool, JOB, {
      requirements: [{ ...submitted[0], weight: 3 }, submitted[1]],
    });

    expect(result).toEqual({ ok: true, requirementsVersion: 3, bumped: true, embedded: true });
    const update = calls.find((c) => c.text.startsWith("UPDATE job_descriptions"))!;
    expect(update.text).toContain("requirements_version = $2");
    expect(update.values).toEqual([JOB, 3]);

    const insert = calls.find((c) => c.text.includes("INSERT INTO job_requirements"))!;
    // job id, NEW version, version to copy embeddings from, then the rows.
    expect(insert.values.slice(0, 3)).toEqual([JOB, 3, 2]);
    // Old rows are kept: old criterion_scores still point at them.
    expect(calls.some((c) => c.text.includes("DELETE FROM job_requirements"))).toBe(false);
    // Only the new labels are embedded, after the transaction.
    expect(embedJobRequirements).toHaveBeenCalledWith(pool, JOB);
  });

  it("keeps the job when embedding the new labels fails", async () => {
    vi.mocked(embedJobRequirements).mockRejectedValue(new Error("rate limited"));
    const { pool } = fakePool(head(1));

    const result = await updateJob(pool, JOB, { requirements: [submitted[0]] });

    expect(result).toEqual({ ok: true, requirementsVersion: 2, bumped: true, embedded: false });
    expect(console.error).toHaveBeenCalled();
  });

  it("edits only the given fields and never touches requirements without a list", async () => {
    const { pool, calls } = fakePool(head(2));

    await updateJob(pool, JOB, { location: "  Makati  ", criteria: EMPTY_HR_CRITERIA });

    const update = calls.find((c) => c.text.startsWith("UPDATE job_descriptions"))!;
    expect(update.text).toContain("location = $2");
    expect(update.text).toContain("criteria = $3");
    expect(update.text).not.toContain("title");
    expect(update.values[1]).toBe("Makati");
    expect(calls.some((c) => c.text.includes("job_requirements") && c.text.includes("INSERT"))).toBe(false);
  });

  it("restores an archived job when a status is chosen", async () => {
    const { pool, calls } = fakePool(head(2));
    await updateJob(pool, JOB, { status: "open" });
    expect(calls.find((c) => c.text.startsWith("UPDATE job_descriptions"))!.text).toContain("archived_at = NULL");
  });

  it("reports an unknown job without writing", async () => {
    const { pool, calls } = fakePool(() => []);
    expect(await updateJob(pool, JOB, { title: "x" })).toEqual({ ok: false, reason: "not_found" });
    expect(calls.some((c) => c.text.startsWith("UPDATE"))).toBe(false);
  });
});

describe("deleteJob", () => {
  const headRow = (status: string, applications: number) => (call: { text: string }) =>
    call.text.includes("FOR UPDATE OF j") ? [{ status, applications, requirements: 4 }] : [];

  it("archives a job that has applicants and keeps everything, logging ids and counts only", async () => {
    const { pool, calls } = fakePool(headRow("open", 3));

    expect(await deleteJob(pool, JOB)).toEqual({ ok: true, action: "archived" });

    const archive = calls.find((c) => c.text.includes("SET status = 'archived'"))!;
    expect(archive.text).toContain("archived_at = now()");
    expect(archive.text).toContain("INSERT INTO deletion_log");
    expect(archive.text).toContain("'job', id, 'archived', 'job_deleted'");
    expect(archive.values).toEqual([JOB, JSON.stringify({ applications: 3, requirements: 4 })]);
    expect(calls.some((c) => c.text.includes("DELETE FROM job_descriptions"))).toBe(false);
  });

  it("hard-deletes a job without applicants (requirements cascade) and logs it", async () => {
    const { pool, calls, statements } = fakePool(headRow("closed", 0));

    expect(await deleteJob(pool, JOB)).toEqual({ ok: true, action: "deleted" });

    const del = calls.find((c) => c.text.includes("DELETE FROM job_descriptions"))!;
    expect(del.text).toContain("'job', id, 'deleted', 'job_deleted'");
    expect(del.values).toEqual([JOB, JSON.stringify({ applications: 0, requirements: 4 })]);
    expect(statements()[0]).toBe("BEGIN");
    expect(statements().at(-1)).toBe("COMMIT");
  });

  it("does nothing the second time for an archived job that still has applicants", async () => {
    const { pool, calls } = fakePool(headRow("archived", 3));
    expect(await deleteJob(pool, JOB)).toEqual({ ok: true, action: "archived" });
    expect(calls.some((c) => c.text.includes("deletion_log"))).toBe(false);
  });

  it("reports an unknown job", async () => {
    const { pool, calls } = fakePool(() => []);
    expect(await deleteJob(pool, JOB)).toEqual({ ok: false, reason: "not_found" });
    expect(calls.some((c) => c.text.includes("deletion_log"))).toBe(false);
  });
});
