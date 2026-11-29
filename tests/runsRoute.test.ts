import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));
vi.mock("@/lib/queue/boss", () => ({ getBoss: vi.fn() }));

import { POST as analyzePost } from "@/app/api/analyze/route";
import { POST as rankPost } from "@/app/api/rank/route";
import { GET as getRunRoute } from "@/app/api/runs/[id]/route";
import { POST } from "@/app/api/runs/route";
import { getPool } from "@/lib/db";
import { getBoss } from "@/lib/queue/boss";
import { SCREEN_QUEUE } from "@/lib/queue/jobs";
import { readRunForm } from "@/lib/screening/runForm";
import { fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "22222222-2222-2222-2222-222222222222";
const RUN = "33333333-3333-3333-3333-333333333333";
const CRITERIA = JSON.stringify({ mustHaveSkills: ["React"] });
const SELECTION = { provider: "anthropic", model: "claude-haiku-5-5" };

interface FormOptions {
  files?: Array<[string, string]>;
  field?: "files" | "file";
  consent?: boolean;
  extra?: Record<string, string>;
}

function makeRequest(options: FormOptions = {}): Request {
  const { files = [["a.pdf", "application/pdf"]], field = "files", consent = true, extra = {} } = options;
  const form = new FormData();
  files.forEach(([name, type]) => form.append(field, new File(["resume"], name, { type })));
  if (consent) form.append("consent", "true");
  Object.entries({ criteria: CRITERIA, ...SELECTION, ...extra }).forEach(([k, v]) => form.append(k, v));
  return new Request("http://localhost/api/runs", { method: "POST", body: form });
}

const baseHandler: RowHandler = (call, index) => {
  if (call.text.includes("INSERT INTO job_descriptions")) return [{ id: JOB }];
  if (call.text.includes("INSERT INTO screening_runs")) return [{ id: RUN }];
  if (call.text.includes("INSERT INTO run_files")) return [{ id: `file-${index}` }];
  return [];
};

function usePool(handler: RowHandler = baseHandler) {
  const fake = fakePool(handler);
  vi.mocked(getPool).mockReturnValue(fake.pool);
  return fake;
}

function useBoss(send = vi.fn().mockResolvedValue("job-1")) {
  vi.mocked(getBoss).mockResolvedValue({ send } as never);
  return send;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/runs", () => {
  it("400s without consent before touching the database", async () => {
    const fake = usePool();
    const res = await POST(makeRequest({ consent: false }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("agreed");
    expect(fake.calls).toHaveLength(0);
  });

  it("400s with no files, and with more than 25", async () => {
    usePool();
    expect((await POST(makeRequest({ files: [] }))).status).toBe(400);

    const many = Array.from({ length: 26 }, (_, i): [string, string] => [`r${i}.pdf`, "application/pdf"]);
    const res = await POST(makeRequest({ files: many }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("at most 25");
  });

  it("400s on a model outside the allowlist before any write", async () => {
    const fake = usePool();
    const res = await POST(makeRequest({ extra: { model: "gpt-9", provider: "openai" } }));
    expect(res.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("400s when the criteria produce no requirement", async () => {
    const fake = usePool();
    const res = await POST(makeRequest({ extra: { criteria: JSON.stringify({}) } }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("at least one criterion");
    expect(fake.calls.some((c) => c.text.includes("INSERT INTO job_descriptions"))).toBe(false);
  });

  it("creates the job, run and files, queues one job per file and answers 202", async () => {
    const fake = usePool();
    const send = useBoss();

    const res = await POST(
      makeRequest({
        files: [
          ["a.pdf", "application/pdf"],
          ["b.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        ],
        extra: { title: "Frontend engineer", jobDescription: "Build UIs." },
      }),
    );

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ runId: RUN, jobId: JOB, total: 2, rejected: [] });

    const job = fake.calls.find((c) => c.text.includes("INSERT INTO job_descriptions"))!;
    expect(job.values.slice(0, 2)).toEqual(["Frontend engineer", "Build UIs."]);

    const run = fake.calls.find((c) => c.text.includes("INSERT INTO screening_runs"))!;
    expect(run.values).toEqual([JOB, "anthropic", "claude-haiku-5-5", "claude-haiku-5-5", expect.any(String), 2]);

    const files = fake.calls.filter((c) => c.text.includes("INSERT INTO run_files"));
    expect(files).toHaveLength(2);
    expect(files[0].values[1]).toBe("a.pdf");
    expect(files[0].values[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.isBuffer(files[0].values[3])).toBe(true);
    expect(fake.statements()).toContain("COMMIT");

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledWith(SCREEN_QUEUE, { runFileId: expect.any(String) });
  });

  it("skips files of the wrong type and reports them, queueing only the rest", async () => {
    usePool();
    const send = useBoss();

    const res = await POST(
      makeRequest({
        files: [
          ["a.pdf", "application/pdf"],
          ["notes.txt", "text/plain"],
        ],
      }),
    );

    expect(res.status).toBe(202);
    const body = (await res.json()) as { total: number; rejected: Array<{ fileName: string; error: string }> };
    expect(body.total).toBe(1);
    expect(body.rejected).toEqual([{ fileName: "notes.txt", error: expect.stringContaining("Invalid file type") }]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("400s when every file is rejected", async () => {
    usePool();
    const res = await POST(makeRequest({ files: [["notes.txt", "text/plain"]] }));
    expect(res.status).toBe(400);
  });

  it("uses an existing job and does not rebuild its requirements", async () => {
    const fake = usePool((call, i) => {
      if (call.text.includes("SELECT criteria FROM job_descriptions")) return [{ criteria: {} }];
      if (call.text.includes("count(*)")) return [{ n: "3" }];
      return baseHandler(call, i);
    });
    useBoss();

    const res = await POST(makeRequest({ extra: { jobId: JOB, criteria: "" } }));

    expect(res.status).toBe(202);
    expect(fake.calls.some((c) => c.text.includes("INSERT INTO job_descriptions"))).toBe(false);
    expect(fake.calls.some((c) => c.text.includes("DELETE FROM job_requirements"))).toBe(false);
  });

  it("rebuilds the requirements of a saved job that has none yet", async () => {
    let counts = 0;
    const fake = usePool((call, i) => {
      if (call.text.includes("SELECT criteria FROM job_descriptions")) {
        return [{ criteria: { mustHaveSkills: ["React"] } }];
      }
      if (call.text.includes("count(*)")) return [{ n: counts++ === 0 ? "0" : "1" }];
      return baseHandler(call, i);
    });
    useBoss();

    const res = await POST(makeRequest({ extra: { jobId: JOB, criteria: "" } }));

    expect(res.status).toBe(202);
    expect(fake.calls.some((c) => c.text.includes("DELETE FROM job_requirements"))).toBe(true);
  });

  it("404s on an unknown job and 400s on a malformed id", async () => {
    usePool();
    expect((await POST(makeRequest({ extra: { jobId: JOB } }))).status).toBe(404);
    expect((await POST(makeRequest({ extra: { jobId: "nope" } }))).status).toBe(400);
  });

  it("drops the run (and its stored files) when queueing fails", async () => {
    const fake = usePool();
    useBoss(vi.fn().mockRejectedValue(new Error("queue down")));

    const res = await POST(makeRequest());

    expect(res.status).toBe(500);
    expect(fake.calls.some((c) => c.text.includes("DELETE FROM screening_runs"))).toBe(true);
  });
});

describe("retired endpoints", () => {
  it("/api/rank and /api/analyze are shims over POST /api/runs", () => {
    expect(rankPost).toBe(POST);
    expect(analyzePost).toBe(POST);
  });

  it("/api/analyze takes a single `file` as a one-candidate run", async () => {
    usePool();
    useBoss();
    const res = await analyzePost(makeRequest({ field: "file" }));
    expect(res.status).toBe(202);
    expect(((await res.json()) as { total: number }).total).toBe(1);
  });
});

describe("GET /api/runs/:id", () => {
  const get = (id: string) =>
    getRunRoute(new Request(`http://localhost/api/runs/${id}`), { params: { id } });

  it("404s on a malformed or unknown id", async () => {
    usePool();
    expect((await get("nope")).status).toBe(404);
    expect((await get(RUN)).status).toBe(404);
  });

  it("returns progress, cost and the per-file outcome", async () => {
    usePool((call) => {
      if (call.text.includes("FROM screening_runs r")) {
        return [
          {
            id: RUN,
            job_description_id: JOB,
            status: "running",
            total: 3,
            completed: 1,
            failed: 1,
            error: null,
            provider: "anthropic",
            extract_model: "claude-haiku-5-5",
            judge_model: "claude-sonnet-5-5",
            embedding_model: "text-embedding-3-small",
            started_at: null,
            finished_at: null,
            created_at: new Date(0),
            cost_usd: "0.5",
          },
        ];
      }
      if (call.text.includes("FROM run_files")) {
        return [
          { id: "f1", file_name: "a.pdf", status: "done", error: null, application_id: "app-1" },
          { id: "f2", file_name: "b.pdf", status: "failed", error: "bad file", application_id: null },
        ];
      }
      return [];
    });

    const res = await get(RUN);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      id: RUN,
      status: "running",
      total: 3,
      completed: 1,
      failed: 1,
      costUsd: 0.5,
      files: [
        { fileName: "a.pdf", status: "done", applicationId: "app-1" },
        { fileName: "b.pdf", status: "failed", error: "bad file" },
      ],
    });
  });
});

describe("readRunForm", () => {
  it("collects `files` and `file`, selection and inline criteria", () => {
    const form = new FormData();
    form.append("consent", "true");
    form.append("files", new File(["x"], "a.pdf"));
    form.append("file", new File(["x"], "b.pdf"));
    form.append("provider", "openai");
    form.append("criteria", CRITERIA);

    const parsed = readRunForm(form);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.files.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(parsed.selection).toEqual({ provider: "openai", model: undefined });
    expect(parsed.criteria?.mustHaveSkills).toEqual(["React"]);
  });

  it("requires consent and a valid job id", () => {
    expect(readRunForm(new FormData())).toMatchObject({ ok: false, status: 400 });
    const form = new FormData();
    form.append("consent", "true");
    form.append("jobId", "not-a-uuid");
    expect(readRunForm(form)).toMatchObject({ ok: false, status: 400 });
  });
});
