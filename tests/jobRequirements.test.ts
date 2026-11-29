import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({ embedTexts: vi.fn() }));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { embedTexts } from "@/lib/llm/embeddings";
import {
  embedJobRequirements,
  replaceJobRequirements,
  saveJobRequirements,
} from "@/lib/rag/jobRequirements";
import { explodeCriteria } from "@/lib/rag/requirements";
import { fakeDb, fakePool } from "./helpers/fakeDb";

const embed = vi.mocked(embedTexts);
const criteria = { ...EMPTY_HR_CRITERIA, mustHaveSkills: ["React"], niceToHaveSkills: ["Next.js"], minYearsExperience: 2 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("replaceJobRequirements", () => {
  it("deletes then inserts every row with a NULL embedding", async () => {
    const { db, calls } = fakeDb();
    await replaceJobRequirements(db, "job-1", explodeCriteria(criteria));

    expect(calls[0].text).toContain("DELETE FROM job_requirements");
    expect(calls[0].values).toEqual(["job-1"]);
    expect(calls[1].text).toContain("INSERT INTO job_requirements");
    expect(calls[1].text).not.toContain("embedding");
    expect(calls[1].values).toEqual([
      "job-1", 1, "React", "must", 5, null,
      "job-1", 2, "At least 2 years of experience", "yoe", 4, 2,
      "job-1", 3, "Next.js", "nice", 2, null,
    ]);
  });

  it("only deletes when there is nothing to insert", async () => {
    const { db, calls } = fakeDb();
    await replaceJobRequirements(db, "job-1", []);
    expect(calls).toHaveLength(1);
  });
});

describe("embedJobRequirements", () => {
  it("embeds the labels of non-yoe rows that have no embedding and stores them", async () => {
    const { db, calls } = fakeDb((c) =>
      c.text.startsWith("SELECT") ? [{ id: "q1", label: "React" }, { id: "q2", label: "Next.js" }] : [],
    );
    embed.mockResolvedValue([[1, 2], [3, 4]]);

    const n = await embedJobRequirements(db, "job-1");

    expect(n).toBe(2);
    expect(calls[0].text).toContain("kind <> 'yoe'");
    expect(calls[0].text).toContain("embedding IS NULL");
    expect(embed).toHaveBeenCalledWith(["React", "Next.js"]);
    expect(calls[1].text).toContain("UPDATE job_requirements");
    expect(calls[1].values).toEqual([["q1", "q2"], ["[1,2]", "[3,4]"]]);
  });

  it("makes no model call when every requirement is already embedded", async () => {
    const { db, calls } = fakeDb();
    expect(await embedJobRequirements(db, "job-1")).toBe(0);
    expect(embed).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
});

describe("saveJobRequirements", () => {
  it("stores the rows and reports embedded", async () => {
    const { pool } = fakePool((c) => (c.text.startsWith("SELECT") ? [{ id: "q1", label: "React" }] : []));
    embed.mockResolvedValue([[1, 2]]);

    expect(await saveJobRequirements(pool, "job-1", criteria)).toEqual({ requirements: 3, embedded: true });
  });

  it("keeps the rows when embedding fails (logged, not thrown)", async () => {
    const { pool, calls } = fakePool((c) => (c.text.startsWith("SELECT") ? [{ id: "q1", label: "React" }] : []));
    embed.mockRejectedValue(new Error("openai down"));

    const out = await saveJobRequirements(pool, "job-1", criteria);

    expect(out).toEqual({ requirements: 3, embedded: false });
    expect(calls.some((c) => c.text.includes("INSERT INTO job_requirements"))).toBe(true);
    expect(console.error).toHaveBeenCalled();
  });

  it("is idempotent: saving the same criteria twice replaces rather than appends", async () => {
    const { pool, calls } = fakePool();
    await saveJobRequirements(pool, "job-1", criteria);
    await saveJobRequirements(pool, "job-1", criteria);
    expect(calls.filter((c) => c.text.includes("DELETE FROM job_requirements"))).toHaveLength(2);
  });
});
