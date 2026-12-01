import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));

import { GET } from "@/app/api/jobs/[id]/shortlist/route";
import { getPool } from "@/lib/db";
import { getShortlist } from "@/lib/records/shortlist";
import { fakeDb, fakePool, type RowHandler } from "./helpers/fakeDb";

const JOB = "22222222-2222-2222-2222-222222222222";
const RUN = "33333333-3333-3333-3333-333333333333";

const app = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  candidate_id: `cand-${id}`,
  resume_id: `res-${id}`,
  full_name: `Name ${id}`,
  email: "jane@example.com",
  phone: "+63 917 123 4567",
  status: "screened",
  rank_score: 80,
  gated: false,
  recruiter_rating: null,
  source: "upload",
  summary: { version: 2, strengths: ["s"], concerns: [] },
  created_at: new Date("2026-01-02T00:00:00Z"),
  file_name: `${id}.pdf`,
  facts: { totalYears: 4 },
  extracted: { candidateName: `Name ${id}` },
  ...over,
});

const score = (appId: string, requirementId: string, rating: number, ids: Array<string | number> = []) => ({
  application_id: appId,
  requirement_id: requirementId,
  rating,
  confidence: 0.9,
  evidence_chunk_ids: ids,
  rationale: "because",
});

/** a3 and a1 tie on score and must-have average (a3 is older); a2 has the best score but is gated. */
const handler: RowHandler = (call) => {
  if (call.text.includes("FROM job_requirements")) {
    return [
      { id: "r1", ordinal: 1, label: "React", kind: "must", weight: 5, version: 1, current_version: 1 },
      { id: "r2", ordinal: 2, label: "AWS", kind: "nice", weight: 2, version: 1, current_version: 1 },
    ];
  }
  if (call.text.includes("FROM applications a")) {
    return [
      app("a1"),
      app("a2", { rank_score: 90, gated: true }),
      app("a3", { created_at: new Date("2026-01-01T00:00:00Z") }),
    ];
  }
  if (call.text.includes("FROM criterion_scores")) {
    return [
      score("a1", "r1", 4, ["11", "12"]),
      score("a1", "r2", 3),
      score("a2", "r1", 2),
      score("a2", "r2", 5),
      score("a3", "r1", 4),
      score("a3", "r2", 3),
      score("a3", "unknown-requirement", 5),
    ];
  }
  return [];
};

describe("getShortlist", () => {
  it("ranks non-gated first, then score, must-have average and created_at", async () => {
    const { db } = fakeDb(handler);
    const { items } = await getShortlist(db, JOB);
    expect(items.map((i) => [i.rank, i.applicationId, i.gated])).toEqual([
      [1, "a3", false],
      [2, "a1", false],
      [3, "a2", true],
    ]);
  });

  it("is order-stable when the database returns rows in another order", async () => {
    const reversed: RowHandler = (call, i) => {
      const rows = handler(call, i);
      return call.text.includes("FROM applications a") ? rows.slice().reverse() : rows;
    };
    const first = await getShortlist(fakeDb(handler).db, JOB);
    const second = await getShortlist(fakeDb(reversed).db, JOB);
    expect(second.items.map((i) => i.applicationId)).toEqual(first.items.map((i) => i.applicationId));
  });

  it("counts, per requirement, how many candidates met it, and the must-haves each one met", async () => {
    const { requirements, items } = await getShortlist(fakeDb(handler).db, JOB);
    expect(requirements.map((r) => [r.id, r.metCount])).toEqual([
      ["r1", 2],
      ["r2", 3],
    ]);
    expect(items.find((i) => i.applicationId === "a2")).toMatchObject({ mustMet: 0, mustTotal: 1 });
    expect(items.find((i) => i.applicationId === "a1")).toMatchObject({ mustMet: 1, mustHaveAvg: 4 });
  });

  it("masks contact details and reads totalYears from the stored facts", async () => {
    const { items } = await getShortlist(fakeDb(handler).db, JOB);
    expect(items[0].email).toBe("j***@example.com");
    expect(items[0].phone).toBe("***67");
    expect(items[0].totalYears).toBe(4);
  });

  it("adds ratings (numeric chunk ids) and the stored body only with detail", async () => {
    const plain = await getShortlist(fakeDb(handler).db, JOB);
    expect(plain.items[0]).not.toHaveProperty("criteria");
    expect(plain.items[0]).not.toHaveProperty("body");

    const detailed = await getShortlist(fakeDb(handler).db, JOB, { detail: true });
    const a1 = detailed.items.find((i) => i.applicationId === "a1")!;
    expect(a1.criteria?.[0]).toMatchObject({ requirementId: "r1", rating: 4, evidenceChunkIds: [11, 12] });
    expect(a1.body).toEqual({ candidateName: "Name a1" });
  });

  it("filters to one run and to screened applications only", async () => {
    const { db, calls } = fakeDb(handler);
    await getShortlist(db, JOB, { runId: RUN });
    const query = calls.find((c) => c.text.includes("FROM applications a"))!;
    expect(query.text).toContain("FROM run_files");
    expect(query.text).toContain("run_id = $2");
    expect(query.text).toContain("a.rank_score IS NOT NULL");
    expect(query.values).toEqual([JOB, RUN]);
  });
});

describe("getShortlist requirements versions", () => {
  /** v2 replaced React with Node.js; a1 was scored on v1 (NULL = legacy = v1), a2 on v2. */
  const versioned: RowHandler = (call, i) => {
    if (call.text.includes("FROM job_requirements")) {
      return [
        { id: "n1", ordinal: 1, label: "Node.js", kind: "must", weight: 5, version: 2, current_version: 2 },
        { id: "n2", ordinal: 2, label: "AWS", kind: "nice", weight: 2, version: 2, current_version: 2 },
        { id: "r1", ordinal: 1, label: "React", kind: "must", weight: 5, version: 1, current_version: 2 },
        { id: "r2", ordinal: 2, label: "AWS", kind: "nice", weight: 2, version: 1, current_version: 2 },
        { id: "r3", ordinal: 3, label: "Jest", kind: "must", weight: 3, version: 1, current_version: 2 },
      ];
    }
    if (call.text.includes("FROM applications a")) {
      return [app("a1", { requirements_version: null }), app("a2", { requirements_version: 2, rank_score: 70 })];
    }
    if (call.text.includes("FROM criterion_scores")) {
      return [score("a1", "r1", 4), score("a1", "r3", 3), score("a2", "n1", 5), score("a2", "n2", 3)];
    }
    return handler(call, i);
  };

  it("flags applications scored on an older version and counts them", async () => {
    const shortlist = await getShortlist(fakeDb(versioned).db, JOB);
    expect(shortlist.requirementsVersion).toBe(2);
    expect(shortlist.staleCount).toBe(1);
    expect(shortlist.items.find((i) => i.applicationId === "a1")).toMatchObject({ stale: true, requirementsVersion: 1 });
    expect(shortlist.items.find((i) => i.applicationId === "a2")).toMatchObject({ stale: false, requirementsVersion: 2 });
  });

  it("lists the current rows, and the older rows only while something is stale", async () => {
    const shortlist = await getShortlist(fakeDb(versioned).db, JOB);
    expect(shortlist.requirements.map((r) => r.id)).toEqual(["n1", "n2"]);
    expect(shortlist.olderRequirements.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);

    const fresh = await getShortlist(fakeDb(handler).db, JOB);
    expect(fresh.staleCount).toBe(0);
    expect(fresh.olderRequirements).toEqual([]);
  });

  it("counts must-haves against the version the application was scored on", async () => {
    const { items } = await getShortlist(fakeDb(versioned).db, JOB);
    // v1 had two must-haves (React, Jest); v2 has one (Node.js).
    expect(items.find((i) => i.applicationId === "a1")).toMatchObject({ mustTotal: 2, mustMet: 2 });
    expect(items.find((i) => i.applicationId === "a2")).toMatchObject({ mustTotal: 1, mustMet: 1 });
  });
});

describe("GET /api/jobs/:id/shortlist", () => {
  const get = (id: string, query = "") =>
    GET(new Request(`http://localhost/api/jobs/${id}/shortlist${query}`), { params: { id } });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getPool).mockReturnValue(fakePool(handler).pool);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("404s on a malformed job id and 400s on a malformed run id", async () => {
    expect((await get("nope")).status).toBe(404);
    expect((await get(JOB, "?runId=nope")).status).toBe(400);
  });

  it("returns the ranked list uncached", async () => {
    const res = await get(JOB, `?runId=${RUN}&detail=1`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { jobId: string; items: Array<{ applicationId: string }> };
    expect(body.jobId).toBe(JOB);
    expect(body.items.map((i) => i.applicationId)).toEqual(["a3", "a1", "a2"]);
  });
});
