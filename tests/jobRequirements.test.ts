import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({ embedTexts: vi.fn() }));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { embedTexts } from "@/lib/llm/embeddings";
import { embedJobRequirements, insertRequirementVersion } from "@/lib/rag/jobRequirements";
import { explodeCriteria } from "@/lib/rag/requirements";
import { fakeDb } from "./helpers/fakeDb";

const embed = vi.mocked(embedTexts);
const criteria = { ...EMPTY_HR_CRITERIA, mustHaveSkills: ["React"], niceToHaveSkills: ["Next.js"], minYearsExperience: 2 };

beforeEach(() => {
  vi.resetAllMocks();
});

describe("insertRequirementVersion", () => {
  it("inserts one version with a NULL embedding and never deletes other versions", async () => {
    const { db, calls } = fakeDb();
    await insertRequirementVersion(db, "job-1", 1, explodeCriteria(criteria));

    expect(calls).toHaveLength(1);
    expect(calls[0].text).toContain("INSERT INTO job_requirements");
    expect(calls[0].text).not.toContain("DELETE");
    expect(calls[0].text).not.toContain("o.embedding");
    expect(calls[0].values).toEqual([
      "job-1", 1,
      1, "React", "must", 5, null,
      2, "At least 2 years of experience", "yoe", 4, 2,
      3, "Next.js", "nice", 2, null,
    ]);
  });

  it("copies the embedding of an earlier version's row with the same label, never for yoe", async () => {
    const { db, calls } = fakeDb();
    await insertRequirementVersion(db, "job-1", 2, explodeCriteria(criteria), 1);

    const [{ text, values }] = calls;
    expect(text).toContain("o.version = $3");
    expect(text).toContain("lower(o.label) = lower(");
    expect(text).toContain("CASE WHEN $6 = 'yoe' THEN NULL");
    // job id, new version, version to copy from, then the rows.
    expect(values.slice(0, 3)).toEqual(["job-1", 2, 1]);
    expect(values.slice(3, 8)).toEqual([1, "React", "must", 5, null]);
  });

  it("does nothing for no rows", async () => {
    const { db, calls } = fakeDb();
    await insertRequirementVersion(db, "job-1", 1, []);
    expect(calls).toHaveLength(0);
  });
});

describe("embedJobRequirements", () => {
  it("embeds the labels of current-version, non-yoe rows that have no embedding and stores them", async () => {
    const { db, calls } = fakeDb((c) =>
      c.text.startsWith("SELECT") ? [{ id: "q1", label: "React" }, { id: "q2", label: "Next.js" }] : [],
    );
    embed.mockResolvedValue([[1, 2], [3, 4]]);

    const n = await embedJobRequirements(db, "job-1");

    expect(n).toBe(2);
    expect(calls[0].text).toContain("kind <> 'yoe'");
    expect(calls[0].text).toContain("embedding IS NULL");
    // Old versions are kept for old scores and must never be embedded again.
    expect(calls[0].text).toContain("r.version = j.requirements_version");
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
