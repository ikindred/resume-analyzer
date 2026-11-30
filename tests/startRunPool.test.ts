import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/queue/boss", () => ({ getBoss: vi.fn() }));
vi.mock("@/lib/settings/settings", () => ({ loadEffectiveEnv: vi.fn(async () => process.env) }));
vi.mock("@/lib/talent/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/talent/search")>()),
  findJobMatches: vi.fn(),
}));
vi.mock("@/lib/talent/addToJob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/talent/addToJob")>()),
  resolvePoolEntries: vi.fn(),
}));

import { POST } from "@/app/api/runs/route";
import { getPool } from "@/lib/db";
import { getBoss } from "@/lib/queue/boss";
import { SCREEN_QUEUE } from "@/lib/queue/jobs";
import { readRunForm } from "@/lib/screening/runForm";
import { resolvePoolEntries } from "@/lib/talent/addToJob";
import { findJobMatches, JobNotIndexedError } from "@/lib/talent/search";
import { fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "22222222-2222-2222-2222-222222222222";
const RUN = "33333333-3333-3333-3333-333333333333";

function makeRequest(extra: Record<string, string> = {}): Request {
  const form = new FormData();
  form.append("files", new File(["resume"], "a.pdf", { type: "application/pdf" }));
  form.append("consent", "true");
  Object.entries({
    jobId: JOB,
    provider: "anthropic",
    model: "claude-haiku-5-5",
    ...extra,
  }).forEach(([k, v]) => form.append(k, v));
  return new Request("http://localhost/api/runs", { method: "POST", body: form });
}

const handler: RowHandler = (call, index) => {
  if (call.text.includes("FROM job_descriptions j WHERE j.id")) {
    return [{ status: "open", requirements_version: 1, n: 2 }];
  }
  if (call.text.includes("INSERT INTO screening_runs")) return [{ id: RUN }];
  if (call.text.includes("INSERT INTO run_files")) return [{ id: `file-${index}` }];
  return [];
};

const pooled = (id: string) => ({
  candidateId: id,
  resumeId: `res-${id}`,
  fileName: `${id}.pdf`,
  fileSha256: `sha-${id}`,
});

const send = vi.fn();
let fake: ReturnType<typeof fakePool>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  fake = fakePool(handler);
  vi.mocked(getPool).mockReturnValue(fake.pool);
  send.mockResolvedValue("job-id");
  vi.mocked(getBoss).mockResolvedValue({ send } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/runs with includePool", () => {
  it("adds the top pool matches to the same run as byte-less files, next to the uploads", async () => {
    vi.mocked(findJobMatches).mockResolvedValue([{ candidateId: "p1" }, { candidateId: "p2" }] as never);
    vi.mocked(resolvePoolEntries).mockResolvedValue({ entries: [pooled("p1"), pooled("p2")], skipped: [] });

    const res = await POST(makeRequest({ includePool: "true" }));

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ runId: RUN, jobId: JOB, total: 3, rejected: [], poolAdded: 2 });

    // The top 20 for the job, then the entries are resolved for exactly those candidates.
    expect(findJobMatches).toHaveBeenCalledWith(fake.pool, JOB, { limit: 20 });
    expect(resolvePoolEntries).toHaveBeenCalledWith(fake.pool, JOB, ["p1", "p2"]);

    const run = fake.calls.find((c) => c.text.includes("INSERT INTO screening_runs"))!;
    expect(run.values[5]).toBe(3); // total = 1 upload + 2 pool entries
    expect(run.values[6]).toBe(1); // the job's requirements version

    const files = fake.calls.filter((c) => c.text.includes("INSERT INTO run_files"));
    expect(files).toHaveLength(3);
    const poolFiles = files.filter((c) => c.text.includes("resume_id"));
    expect(poolFiles.map((c) => c.values)).toEqual([
      [RUN, "p1.pdf", "sha-p1", "res-p1"],
      [RUN, "p2.pdf", "sha-p2", "res-p2"],
    ]);

    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledWith(SCREEN_QUEUE, { runFileId: expect.any(String) });
  });

  it("does not look at the pool unless asked", async () => {
    const res = await POST(makeRequest());

    expect(res.status).toBe(202);
    expect(((await res.json()) as { poolAdded: number }).poolAdded).toBe(0);
    expect(findJobMatches).not.toHaveBeenCalled();
  });

  it("starts with only the uploads when no pool candidate qualifies", async () => {
    vi.mocked(findJobMatches).mockResolvedValue([]);
    vi.mocked(resolvePoolEntries).mockResolvedValue({ entries: [], skipped: [] });

    const res = await POST(makeRequest({ includePool: "true" }));

    expect(await res.json()).toMatchObject({ total: 1, poolAdded: 0 });
  });

  it("400s, before storing a run, when the job's requirements cannot be indexed", async () => {
    vi.mocked(findJobMatches).mockRejectedValue(new JobNotIndexedError());

    const res = await POST(makeRequest({ includePool: "true" }));

    expect(res.status).toBe(400);
    expect(fake.calls.some((c) => c.text.includes("INSERT INTO screening_runs"))).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("readRunForm includePool", () => {
  const base = () => {
    const form = new FormData();
    form.append("consent", "true");
    form.append("jobId", JOB);
    return form;
  };

  it("is true only for the exact value 'true'", () => {
    const on = base();
    on.append("includePool", "true");
    expect(readRunForm(on)).toMatchObject({ ok: true, includePool: true });

    const off = base();
    off.append("includePool", "yes");
    expect(readRunForm(off)).toMatchObject({ ok: true, includePool: false });
    expect(readRunForm(base())).toMatchObject({ ok: true, includePool: false });
  });
});
