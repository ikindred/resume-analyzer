import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({
  embedTexts: vi.fn(),
  getEmbeddingConfig: () => ({ provider: "openai", model: "text-embedding-3-small", dim: 2 }),
}));

import { embedTexts } from "@/lib/llm/embeddings";
import { embedResume } from "@/lib/rag/embedResume";
import { fakePool, type RecordedCall } from "./helpers/fakeDb";
import { seniorDev } from "./fixtures/extractions";

const embed = vi.mocked(embedTexts);

function resumeDb(opts: { model?: string | null; lockedModel?: string | null; missing?: boolean } = {}) {
  return fakePool((call: RecordedCall) => {
    if (call.text.includes("FOR UPDATE")) return [{ embedding_model: opts.lockedModel ?? null }];
    if (call.text.startsWith("SELECT extracted")) {
      return opts.missing
        ? []
        : [{ extracted: seniorDev, raw_text: "", embedding_model: opts.model ?? null }];
    }
    return [];
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  embed.mockImplementation(async (texts: string[]) => texts.map(() => [0.1, 0.2]));
});

describe("embedResume", () => {
  it("chunks, embeds, stores the chunks and sets embedding_model in one transaction", async () => {
    const { pool, calls, statements } = resumeDb();

    const out = await embedResume(pool, "res-1");

    expect(out).toEqual({ status: "embedded", chunks: 8, model: "text-embedding-3-small" });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0][0]).toHaveLength(8);
    expect(statements()).toEqual([
      "SELECT extracted, raw_text,",
      "BEGIN",
      "SELECT embedding_model FROM",
      "DELETE FROM resume_chunks",
      "INSERT INTO resume_chunks",
      "UPDATE resumes SET",
      "COMMIT",
    ]);

    const insert = calls.find((c) => c.text.includes("INSERT INTO resume_chunks"))!;
    expect(insert.text).toContain("::vector");
    expect(insert.values).toHaveLength(8 * 6);
    expect(insert.values.slice(0, 6)).toEqual([
      "res-1",
      "summary",
      1,
      expect.stringContaining("Summary"),
      { tag: "summary" },
      "[0.1,0.2]",
    ]);
    const update = calls.find((c) => c.text.includes("UPDATE resumes"))!;
    expect(update.values).toEqual(["res-1", "text-embedding-3-small"]);
  });

  it("is a no-op when the resume is already indexed: no model call, no writes", async () => {
    const { pool, calls } = resumeDb({ model: "text-embedding-3-small" });

    expect(await embedResume(pool, "res-1")).toEqual({ status: "skipped" });

    expect(embed).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it("re-embeds an indexed resume with force, replacing its chunks", async () => {
    const { pool, calls } = resumeDb({ model: "old-model" });

    const out = await embedResume(pool, "res-1", { force: true });

    expect(out.status).toBe("embedded");
    expect(calls.some((c) => c.text.includes("DELETE FROM resume_chunks"))).toBe(true);
  });

  it("writes nothing when the embedding request fails", async () => {
    const { pool, statements } = resumeDb();
    embed.mockRejectedValue(new Error("openai down"));

    await expect(embedResume(pool, "res-1")).rejects.toThrow("openai down");

    expect(statements()).toEqual(["SELECT extracted, raw_text,"]);
  });

  it("skips when another worker indexed it while this one was embedding", async () => {
    const { pool, statements } = resumeDb({ lockedModel: "text-embedding-3-small" });

    expect(await embedResume(pool, "res-1")).toEqual({ status: "skipped" });

    expect(statements()).not.toContain("DELETE FROM resume_chunks");
    expect(statements().at(-1)).toBe("COMMIT");
  });

  it("marks a resume with nothing to index as indexed, without a model call", async () => {
    const { pool, calls } = fakePool((c) => {
      if (c.text.includes("FOR UPDATE")) return [{ embedding_model: null }];
      if (c.text.startsWith("SELECT extracted")) return [{ extracted: {}, raw_text: "", embedding_model: null }];
      return [];
    });

    expect(await embedResume(pool, "res-1")).toEqual({
      status: "embedded",
      chunks: 0,
      model: "text-embedding-3-small",
    });
    expect(embed).not.toHaveBeenCalled();
    expect(calls.some((c) => c.text.includes("INSERT INTO resume_chunks"))).toBe(false);
    expect(calls.some((c) => c.text.includes("UPDATE resumes"))).toBe(true);
    expect(console.warn).toHaveBeenCalled();
  });

  it("throws for an unknown resume", async () => {
    const { pool } = resumeDb({ missing: true });
    await expect(embedResume(pool, "nope")).rejects.toThrow("Resume nope not found");
  });
});
