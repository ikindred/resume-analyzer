import { describe, expect, it } from "vitest";
import { keywordQuery, retrieveEvidence, rrfMerge, rrfScores } from "@/lib/rag/retrieve";
import { fakeDb } from "./helpers/fakeDb";

describe("rrfScores", () => {
  it("sums 1 / (k + rank) over the lists an id appears in, counting a repeated id once", () => {
    const scores = rrfScores([[1, 2, 1], [2]]);
    expect(scores.get(1)).toBeCloseTo(1 / 61);
    expect(scores.get(2)).toBeCloseTo(1 / 62 + 1 / 61);
    expect(scores.size).toBe(2);
  });

  it("honours a custom k and returns an empty map for no lists", () => {
    expect(rrfScores([[7]], 0).get(7)).toBe(1);
    expect(rrfScores([]).size).toBe(0);
  });

  it("agrees with rrfMerge on the order (best score first)", () => {
    const lists = [[1, 2, 3], [3, 4]];
    const byScore = Array.from(rrfScores(lists).entries())
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .map(([id]) => id);
    expect(rrfMerge(lists, { limit: 10 })).toEqual(byScore);
  });
});

describe("rrfMerge", () => {
  it("keeps the order of a single list", () => {
    expect(rrfMerge([[3, 1, 2]])).toEqual([3, 1, 2]);
  });

  it("ranks an id found by both lists above ids found by one", () => {
    // id 3: 1/63 + 1/61; id 1: 1/61; ids 2 and 4 both 1/62, so the lower id wins.
    expect(rrfMerge([[1, 2, 3], [3, 4]])).toEqual([3, 1, 2, 4]);
  });

  it("scores 1 / (k + rank) with k = 60 by default and honours a custom k", () => {
    // id 9 is rank 2 in list A and rank 1 in list B: 1/62 + 1/61 beats id 1 (1/61 only).
    expect(rrfMerge([[1, 9], [9]])).toEqual([9, 1]);
    // With k = 0: ids 1 and 3 score 1 (rank 1), id 2 scores 1/2 + 1/3, id 4 scores 1/2.
    expect(rrfMerge([[1, 2], [3, 4, 2]], { k: 0 })).toEqual([1, 3, 2, 4]);
  });

  it("breaks ties on id ascending, whatever the input order", () => {
    expect(rrfMerge([[7], [5]])).toEqual([5, 7]);
    expect(rrfMerge([[5], [7]])).toEqual([5, 7]);
  });

  it("counts an id repeated inside one list once, at its best rank", () => {
    expect(rrfMerge([[1, 1, 2]])).toEqual([1, 2]);
  });

  it("returns at most `limit` ids (default 5) and handles empty input", () => {
    expect(rrfMerge([[1, 2, 3, 4, 5, 6, 7]])).toHaveLength(5);
    expect(rrfMerge([[1, 2, 3]], { limit: 2 })).toEqual([1, 2]);
    expect(rrfMerge([])).toEqual([]);
    expect(rrfMerge([[], []])).toEqual([]);
  });

  it("is deterministic for identical inputs", () => {
    const lists = [[4, 2, 9, 1], [2, 8, 4]];
    expect(rrfMerge(lists)).toEqual(rrfMerge(lists));
  });
});

describe("keywordQuery", () => {
  it("OR-joins unique lowercase words and drops one-letter noise and punctuation", () => {
    expect(keywordQuery("Experience with React, React & Node.js (REST)")).toBe(
      "experience | with | react | node | js | rest",
    );
  });

  it("returns null when no usable word is left", () => {
    expect(keywordQuery("  ! ? ")).toBeNull();
    expect(keywordQuery("")).toBeNull();
  });
});

describe("retrieveEvidence", () => {
  const input = { resumeId: "resume-1", requirementId: "req-1", label: "Experience with React" };

  it("merges vector and keyword hits, returns chunks in RRF order with numeric ids and tags", async () => {
    const { db, calls } = fakeDb((call) => {
      if (call.text.includes("c.embedding <=>")) return [{ id: "11" }, { id: "12" }, { id: "13" }];
      if (call.text.includes("to_tsquery")) return [{ id: "13" }, { id: "11" }];
      return [
        { id: "11", section: "experience", ordinal: 1, content: "React dev", meta: { tag: "exp-1" } },
        { id: "12", section: "skills", ordinal: 2, content: "CSS", meta: null },
        { id: "13", section: "project", ordinal: 3, content: "React app", meta: { tag: "proj-1" } },
      ];
    });

    const chunks = await retrieveEvidence(db, input);

    // 11: vec rank1 + kw rank2; 13: vec rank3 + kw rank1; 12: vec rank2 only.
    expect(chunks.map((c) => c.id)).toEqual([11, 13, 12]);
    expect(chunks.map((c) => c.tag)).toEqual(["exp-1", "proj-1", "skills-2"]);
    expect(calls[0].values).toEqual(["resume-1", "req-1"]);
    expect(calls[1].values).toEqual(["resume-1", "experience | with | react"]);
    expect(calls[2].values).toEqual(["resume-1", [11, 13, 12]]);
  });

  it("uses the stored requirement embedding, never an embedding call", async () => {
    const { db, calls } = fakeDb(() => []);
    await retrieveEvidence(db, input);
    expect(calls[0].text).toContain("r.embedding");
    expect(calls[0].text).toContain("r.embedding IS NOT NULL");
  });

  it("skips the keyword query when the label has no usable word and the fetch when nothing matched", async () => {
    const { db, calls } = fakeDb(() => []);
    const chunks = await retrieveEvidence(db, { ...input, label: "?!" });
    expect(chunks).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("scopes every query to the resume", async () => {
    const { db, calls } = fakeDb((call) => (call.text.includes("c.embedding <=>") ? [{ id: 1 }] : []));
    await retrieveEvidence(db, input);
    calls.forEach((call) => expect(call.values[0]).toBe("resume-1"));
  });
});
