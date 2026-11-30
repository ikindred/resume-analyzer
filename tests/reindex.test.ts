import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({
  embedTexts: vi.fn(),
  getEmbeddingConfig: () => ({ provider: "openai", model: "model-b", dim: 2 }),
}));
vi.mock("@/lib/rag/embedResume", () => ({ embedResume: vi.fn() }));

import { embedTexts } from "@/lib/llm/embeddings";
import { embedResume } from "@/lib/rag/embedResume";
import { reindexAll } from "@/lib/rag/reindex";
import { fakePool, type RecordedCall } from "./helpers/fakeDb";

const embed = vi.mocked(embedTexts);
const rebuild = vi.mocked(embedResume);

function dbWith(opts: { chunks?: Array<{ id: string; content: string }> } = {}) {
  const chunks = opts.chunks ?? [{ id: "1", content: "a" }, { id: "2", content: "b" }];
  return fakePool((c: RecordedCall) => {
    if (c.text.includes("FROM job_descriptions")) {
      return [
        { id: "j1", criteria: { mustHaveSkills: ["React"] } },
        { id: "j2", criteria: {} },
      ];
    }
    if (c.text.includes("FROM resumes")) return [{ id: "r1" }];
    if (c.text.includes("FROM resume_chunks") && c.text.includes("count(*)")) return [{ n: "2" }];
    if (c.text.includes("FROM resume_chunks")) return chunks;
    if (c.text.includes("FROM job_requirements")) return [{ id: "q1", label: "React" }];
    return [];
  });
}

const writes = (calls: RecordedCall[]) => calls.filter((c) => /^\s*(INSERT|UPDATE|DELETE)/.test(c.text));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  embed.mockImplementation(async (texts: string[]) => texts.map(() => [0.5, 0.5]));
});

describe("reindexAll", () => {
  it("re-embeds resumes not on the current model, and all requirements", async () => {
    const { pool, calls } = dbWith();

    const counts = await reindexAll(pool);

    expect(counts).toEqual({ jobsBackfilled: 1, resumes: 1, chunks: 2, requirements: 1, failedResumes: 0 });
    const select = calls.find((c) => c.text.includes("FROM resumes"))!;
    expect(select.text).toContain("embedding_model IS DISTINCT FROM $1");
    expect(select.values).toEqual(["model-b"]);

    const chunkUpdate = calls.find((c) => c.text.includes("UPDATE resume_chunks"))!;
    expect(chunkUpdate.values).toEqual([["1", "2"], ["[0.5,0.5]", "[0.5,0.5]"]]);
    expect(calls.find((c) => c.text.includes("UPDATE resumes"))!.values).toEqual(["r1", "model-b"]);
    expect(calls.find((c) => c.text.includes("UPDATE job_requirements"))!.values).toEqual([["q1"], ["[0.5,0.5]"]]);
  });

  it("creates requirement rows for existing jobs that have none (skips empty criteria)", async () => {
    const { pool, calls } = dbWith();
    await reindexAll(pool);
    const inserts = calls.filter((c) => c.text.includes("INSERT INTO job_requirements"));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].values[0]).toBe("j1");
  });

  it("--missing only touches rows with no embedding", async () => {
    const { pool, calls } = dbWith();
    await reindexAll(pool, { missingOnly: true });
    expect(calls.find((c) => c.text.includes("FROM resumes"))!.text).toContain("embedding_model IS NULL");
    expect(calls.find((c) => c.text.includes("SELECT id, label FROM job_requirements"))!.text).toContain(
      "AND embedding IS NULL",
    );
  });

  it("--force selects every resume", async () => {
    const { pool, calls } = dbWith();
    await reindexAll(pool, { force: true });
    expect(calls.find((c) => c.text.includes("FROM resumes"))!.text).not.toContain("WHERE");
  });

  it("--dry-run counts without model calls or writes", async () => {
    const { pool, calls } = dbWith();

    const counts = await reindexAll(pool, { dryRun: true });

    expect(counts).toMatchObject({ jobsBackfilled: 1, resumes: 1, chunks: 2, requirements: 1 });
    expect(embed).not.toHaveBeenCalled();
    expect(writes(calls)).toEqual([]);
  });

  it("chunks a resume that never had chunks instead of skipping it", async () => {
    const { pool } = dbWith({ chunks: [] });
    rebuild.mockResolvedValue({ status: "embedded", chunks: 6, model: "model-b" });

    const counts = await reindexAll(pool);

    expect(rebuild).toHaveBeenCalledWith(pool, "r1", { force: true });
    expect(counts.chunks).toBe(6);
  });

  it("counts a failing resume and keeps going", async () => {
    const { pool } = dbWith();
    embed.mockRejectedValueOnce(new Error("openai down"));

    const counts = await reindexAll(pool);

    expect(counts).toMatchObject({ resumes: 0, failedResumes: 1, requirements: 1 });
    expect(console.error).toHaveBeenCalled();
  });
});
