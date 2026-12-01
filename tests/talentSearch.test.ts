import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/rag/jobRequirements", () => ({ embedJobRequirements: vi.fn() }));

import { embedJobRequirements } from "@/lib/rag/jobRequirements";
import {
  filterSql,
  JobNotFoundError,
  JobNotIndexedError,
  searchPool,
  toSnippet,
} from "@/lib/talent/search";
import { fakeDb, type RowHandler } from "./helpers/fakeDb";

const chunkRow = (
  id: number,
  candidate: string,
  meta: unknown = { tag: `exp-${id}`, title: "Dev", company: "Acme" },
) => ({
  id: String(id),
  candidate_id: candidate,
  section: "experience",
  ordinal: id,
  content: `chunk ${id} text`,
  meta,
});

const profileRow = (id: string) => ({
  candidate_id: id,
  full_name: `Name ${id}`,
  application_id: null,
  job_description_id: null,
  status: null,
  rank_score: null,
  last_screened: null,
  facts: { totalYears: 6 },
  latest_title: "Dev",
  skills: ["React"],
});

const isVec = (text: string) => text.includes("c.embedding <=> $1::vector");
const isKw = (text: string) => text.includes("to_tsquery('english', $1)");
const isProfiles = (text: string) => text.includes("c.id = ANY($1::uuid[])");

const embed = vi.fn(async (_texts: string[]) => [[0.1, 0.2]]);

beforeEach(() => {
  vi.resetAllMocks();
  embed.mockResolvedValue([[0.1, 0.2]]);
});

describe("toSnippet", () => {
  it("collapses whitespace and cuts long text at a word boundary", () => {
    expect(toSnippet("  a\n\n b   c ")).toBe("a b c");
    const long = "word ".repeat(100);
    const out = toSnippet(long, 50);
    expect(out.length).toBeLessThanOrEqual(51);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toMatch(/wor…$/);
  });
});

describe("filterSql", () => {
  it("adds nothing without filters", () => {
    const params: unknown[] = [];
    expect(filterSql({}, params)).toBe("");
    expect(params).toEqual([]);
  });

  it("numbers its parameters after the ones already in use", () => {
    const params: unknown[] = ["vec", "x"];
    const sql = filterSql(
      { minYears: 3, skills: ["react", "payments"], excludeRejected: true, screenedWithinMonths: 6 },
      params,
    );

    expect(params).toEqual(["vec", "x", 3, "react", "payments", 6]);
    expect(sql).toContain("totalYears");
    expect(sql).toContain(">= $3");
    expect(sql).toContain("plainto_tsquery('english', $4)");
    expect(sql).toContain("plainto_tsquery('english', $5)");
    expect(sql).toContain("<> 'rejected'");
    expect(sql).toContain("make_interval(months => $6::int)");
  });
});

describe("searchPool (free text)", () => {
  const handler: RowHandler = (call) => {
    if (isVec(call.text)) return [chunkRow(1, "cand-a"), chunkRow(2, "cand-b")];
    if (isKw(call.text)) return [chunkRow(2, "cand-b")];
    if (isProfiles(call.text)) return [profileRow("cand-a"), profileRow("cand-b")];
    return [];
  };

  it("embeds the query once, fuses vector and keyword hits and cites the best chunk", async () => {
    const { db, calls } = fakeDb(handler);

    const items = await searchPool(db, { query: "react payments" }, { embed });

    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(["react payments"]);
    // cand-b is found by both lists, so it outranks cand-a.
    expect(items.map((i) => i.candidateId)).toEqual(["cand-b", "cand-a"]);
    expect(items[0].matchScore).toBeGreaterThan(items[1].matchScore);
    expect(items[0].snippet).toEqual({ tag: "#exp-2 · Dev", text: "chunk 2 text" });
    expect(items[0]).toMatchObject({ fullName: "Name cand-b", title: "Dev", totalYears: 6, skills: ["React"] });
    expect(items[0].mustMet).toBeUndefined();

    const vec = calls.find((c) => isVec(c.text))!;
    expect(vec.values[0]).toBe("[0.1,0.2]");
    const kw = calls.find((c) => isKw(c.text))!;
    expect(kw.values[0]).toBe("react | payments");
  });

  it("restricts every query to indexed resumes of applicants still inside retention", async () => {
    const { db, calls } = fakeDb(handler);
    await searchPool(db, { query: "react" }, { embed });

    const searchCalls = calls.filter((c) => isVec(c.text) || isKw(c.text));
    expect(searchCalls).toHaveLength(2);
    searchCalls.forEach((c) => {
      expect(c.text).toContain("r.embedding_model IS NOT NULL");
      expect(c.text).toContain("cand.retain_until >= CURRENT_DATE");
    });
    // The final cards are filtered by retention as well.
    expect(calls.find((c) => isProfiles(c.text))!.text).toContain("retain_until >= CURRENT_DATE");
  });

  it("applies the filters in SQL, before ranking", async () => {
    const { db, calls } = fakeDb(handler);
    await searchPool(
      db,
      { query: "react", filters: { minYears: 3, skills: ["react"], excludeRejected: true, screenedWithinMonths: 6 } },
      { embed },
    );

    const vec = calls.find((c) => isVec(c.text))!;
    expect(vec.values.slice(1)).toEqual([3, "react", 6]);
    expect(vec.text).toContain("<> 'rejected'");
  });

  it("skips the keyword query when the text has no usable word", async () => {
    const { db, calls } = fakeDb(handler);
    await searchPool(db, { query: "!!" }, { embed });
    expect(calls.some((c) => isKw(c.text))).toBe(false);
  });

  it("drops a candidate whose record disappeared between the search and the card lookup", async () => {
    const { db } = fakeDb((call, index) => (isProfiles(call.text) ? [profileRow("cand-a")] : handler(call, index)));
    const items = await searchPool(db, { query: "react" }, { embed });
    expect(items.map((i) => i.candidateId)).toEqual(["cand-a"]);
  });
});

describe("searchPool (match against a job)", () => {
  const exists = (text: string) => text.includes("SELECT 1 FROM job_descriptions");
  const requirements = (text: string) => text.includes("embedding IS NOT NULL AS indexed");
  const matching = (text: string) => text.includes("CROSS JOIN LATERAL");
  const chunks = (text: string) => text.includes("FROM resume_chunks WHERE id = ANY($1::bigint[])");

  const handler: RowHandler = (call) => {
    if (exists(call.text)) return [{ "?column?": 1 }];
    if (requirements(call.text)) {
      return [
        { id: "r-must", kind: "must", indexed: true },
        { id: "r-nice", kind: "nice", indexed: true },
      ];
    }
    if (matching(call.text)) {
      return [
        { candidate_id: "cand-a", requirement_id: "r-must", chunk_id: "5", sim: "0.8" },
        { candidate_id: "cand-b", requirement_id: "r-must", chunk_id: "6", sim: "0.2" },
      ];
    }
    if (chunks(call.text)) {
      return [{ id: "5", section: "experience", ordinal: 1, content: "React payments", meta: { tag: "exp-1" } }];
    }
    if (isProfiles(call.text)) return [profileRow("cand-a"), profileRow("cand-b")];
    return [];
  };

  const JOB = "11111111-1111-4111-8111-111111111111";

  it("scores the must-haves from stored embeddings with no embedding call", async () => {
    const { db, calls } = fakeDb(handler);

    const items = await searchPool(db, { query: "", jobId: JOB }, { embed, minSim: 0.35 });

    expect(embed).not.toHaveBeenCalled();
    // Only the must-have is matched; the nice-to-have is left out.
    const match = calls.find((c) => matching(c.text))!;
    expect(match.values.slice(0, 2)).toEqual([JOB, ["r-must"]]);
    expect(match.text).toContain("a.job_description_id = $1");
    expect(match.text).toContain("cand.retain_until >= CURRENT_DATE");

    expect(items.map((i) => i.candidateId)).toEqual(["cand-a", "cand-b"]);
    expect(items[0]).toMatchObject({ matchScore: 80, mustMet: { met: 1, total: 1 } });
    expect(items[0].snippet).toEqual({ tag: "#exp-1", text: "React payments" });
    expect(items[1]).toMatchObject({ mustMet: { met: 0, total: 1 } });
  });

  describe("candidates already screened for the job", () => {
    const passing = (text: string) => text.includes("SELECT a.id AS application_id");
    const withScreened = (passingRows: Array<{ application_id: string }>): RowHandler => (call, index) => {
      if (passing(call.text)) return passingRows;
      if (call.text.includes("FROM job_requirements r JOIN job_descriptions j")) {
        return [{ id: "r-must", ordinal: 1, label: "Python", kind: "must", weight: 5, version: 1, current_version: 1 }];
      }
      if (call.text.includes("a.recruiter_rating")) {
        return [
          {
            id: "app-s",
            candidate_id: "cand-s",
            resume_id: "res-s",
            full_name: "Screened Sam",
            email: null,
            phone: null,
            status: "new",
            rank_score: 81.4,
            gated: false,
            recruiter_rating: null,
            source: "upload",
            summary: { version: 2, strengths: [], concerns: [], fit: "strong", gates: { failed: [] } },
            requirements_version: 1,
            created_at: new Date("2026-12-01T00:00:00Z"),
            file_name: "sam.pdf",
            latest_title: "AI Engineer",
            facts: { totalYears: 5 },
            extracted: null,
          },
        ];
      }
      if (call.text.includes("FROM criterion_scores cs")) {
        return [
          { application_id: "app-s", requirement_id: "r-must", rating: 5, confidence: 0.9, evidence_chunk_ids: [], rationale: "ok" },
        ];
      }
      if (isProfiles(call.text)) return [profileRow("cand-s"), profileRow("cand-a"), profileRow("cand-b")];
      return handler(call, index);
    };

    it("ranks them first by their real score, linked to this job's application, then the unscreened matches", async () => {
      const { db } = fakeDb(withScreened([{ application_id: "app-s" }]));

      const items = await searchPool(db, { query: "", jobId: JOB }, { embed, minSim: 0.35 });

      expect(items.map((i) => i.candidateId)).toEqual(["cand-s", "cand-a", "cand-b"]);
      expect(items[0]).toMatchObject({
        matchScore: 81.4,
        applicationId: "app-s",
        jobId: JOB,
        mustMet: { met: 1, total: 1 },
        screened: { recommendation: expect.any(String) },
      });
      expect(items[1].screened).toBeUndefined();
    });

    it("applies the filters to them in SQL, and leaves out whoever does not pass", async () => {
      const { db, calls } = fakeDb(withScreened([]));

      const items = await searchPool(db, { query: "", jobId: JOB, filters: { minYears: 3 } }, { embed, minSim: 0.35 });

      const sql = calls.find((c) => passing(c.text))!;
      expect(sql.text).toContain("r.facts->>'totalYears'");
      expect(sql.text).toContain(">= $2");
      expect(sql.values).toEqual([JOB, 3]);
      expect(items.map((i) => i.candidateId)).toEqual(["cand-a", "cand-b"]);
    });
  });

  it("with a query too, keeps only candidates the free search also finds", async () => {
    const { db } = fakeDb((call, index) => (isVec(call.text) ? [chunkRow(5, "cand-a")] : handler(call, index)));

    const items = await searchPool(db, { query: "react", jobId: JOB }, { embed, minSim: 0.35 });

    expect(embed).toHaveBeenCalledTimes(1);
    expect(items.map((i) => i.candidateId)).toEqual(["cand-a"]);
  });

  it("uses every non-yoe requirement when the job has no must-have", async () => {
    const { db, calls } = fakeDb((call, index) =>
      requirements(call.text)
        ? [
            { id: "r-nice", kind: "nice", indexed: true },
            { id: "r-soft", kind: "soft", indexed: true },
          ]
        : handler(call, index),
    );
    await searchPool(db, { query: "", jobId: JOB }, { embed });
    expect(calls.find((c) => matching(c.text))!.values[1]).toEqual(["r-nice", "r-soft"]);
  });

  it("throws JobNotFoundError for an unknown job", async () => {
    const { db } = fakeDb((call, index) => (exists(call.text) ? [] : handler(call, index)));
    await expect(searchPool(db, { query: "", jobId: JOB }, { embed })).rejects.toBeInstanceOf(JobNotFoundError);
  });

  it("embeds the job's own requirements once when they were never indexed, and fails if they still are not", async () => {
    vi.mocked(embedJobRequirements).mockResolvedValue(0);
    const { db } = fakeDb((call, index) =>
      requirements(call.text) ? [{ id: "r-must", kind: "must", indexed: false }] : handler(call, index),
    );

    await expect(searchPool(db, { query: "", jobId: JOB }, { embed })).rejects.toBeInstanceOf(JobNotIndexedError);
    expect(embedJobRequirements).toHaveBeenCalledTimes(1);
    expect(embedJobRequirements).toHaveBeenCalledWith(db, JOB);
  });
});
