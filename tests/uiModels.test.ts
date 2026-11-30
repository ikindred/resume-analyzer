import { describe, expect, it, vi } from "vitest";
import type { ShortlistItem } from "@/lib/records/shortlist";
import { buildCriterionViews } from "@/lib/screening/criterionViews";
import { displayName, sourceLabel, toShortlistRow } from "@/lib/screening/shortlistRows";
import { markCurrent, type PricingRow } from "@/lib/settings/pricing";
import { filterPool, NO_FILTERS, type PoolCandidate } from "@/lib/talent/poolFilters";
import { searchTalentPool, TalentSearchUnavailableError } from "@/lib/talent/client";
import { pipelineActions } from "@/lib/ui/pipeline";

describe("pipelineActions", () => {
  it("offers one forward step plus reject, and reopen after a rejection", () => {
    expect(pipelineActions("screened").map((a) => a.next)).toEqual(["rejected", "shortlisted"]);
    expect(pipelineActions("shortlisted").find((a) => a.primary)?.next).toBe("interview");
    expect(pipelineActions("interview").find((a) => a.primary)?.label).toBe("Move to offer");
    expect(pipelineActions("offer").map((a) => a.next)).toEqual(["rejected"]);
    expect(pipelineActions("rejected")).toEqual([
      { label: "Reopen", next: "screened", primary: true, danger: false },
    ]);
    expect(pipelineActions("weird")).toEqual([]);
  });

  it("marks reject as the danger action", () => {
    expect(pipelineActions("screened").find((a) => a.next === "rejected")?.danger).toBe(true);
  });
});

describe("buildCriterionViews", () => {
  const requirements = [
    { id: "r1", label: "React", kind: "must", weight: 5 },
    { id: "r2", label: "5+ years", kind: "yoe", weight: 4 },
    { id: "r3", label: "AWS", kind: "nice", weight: 2 },
  ];
  const chunks = [{ id: 11, section: "experience", ordinal: 1, content: "Led React.", tag: "#exp-1" }];

  it("follows requirement order, attaches cited text and drops unscored requirements", () => {
    const views = buildCriterionViews(
      requirements,
      [
        { requirementId: "r2", rating: 5, confidence: 1, evidenceChunkIds: [], rationale: "7.2 years" },
        { requirementId: "r1", rating: 4, confidence: 0.9, evidenceChunkIds: [11, 99], rationale: "Led React." },
      ],
      chunks,
    );
    expect(views.map((v) => v.label)).toEqual(["React", "5+ years"]);
    expect(views[0].chunks).toEqual([{ id: 11, tag: "#exp-1", text: "Led React." }]);
    expect(views[0].computed).toBe(false);
    expect(views[1]).toMatchObject({ computed: true, chunks: [], rationale: "7.2 years" });
  });

  it("keeps a missing rationale as an empty string", () => {
    const [view] = buildCriterionViews(
      requirements,
      [{ requirementId: "r3", rating: 2, confidence: null, evidenceChunkIds: [], rationale: null }],
      [],
    );
    expect(view).toMatchObject({ rationale: "", confidence: null, rating: 2 });
  });
});

describe("shortlist rows", () => {
  const item = {
    rank: 2,
    applicationId: "a1",
    candidateId: "c1",
    resumeId: "r1",
    fullName: "  ",
    email: "j***@example.com",
    phone: "***67",
    fileName: "jane.pdf",
    status: "screened",
    rankScore: 80,
    gated: false,
    recruiterRating: null,
    source: "talent_pool",
    createdAt: new Date(),
    totalYears: 4,
    facts: { totalYears: 4, companyCount: 2, longestGapMonths: 0 },
    latestTitle: "Engineer",
    mustHaveAvg: 4,
    mustMet: 1,
    mustTotal: 1,
    reportRank: 2,
    recommendation: "for_interview" as const,
    recommendationReason: "Meets the must-haves",
    lacking: { must: [], nice: [], facts: [] },
    summary: { secret: true },
  } as unknown as ShortlistItem;

  it("keeps only what the table needs (no contact, summary or dates)", () => {
    const row = toShortlistRow(item);
    expect(row).not.toHaveProperty("email");
    expect(row).not.toHaveProperty("summary");
    expect(row).not.toHaveProperty("createdAt");
    expect(row).toMatchObject({ rank: 2, title: "Engineer", source: "talent_pool" });
  });

  it("falls back to the file name for an unnamed candidate and labels sources", () => {
    expect(displayName(toShortlistRow(item))).toBe("jane.pdf");
    expect(displayName({ fullName: "", fileName: "" })).toBe("Unnamed candidate");
    expect(sourceLabel("talent_pool")).toBe("Talent pool");
    expect(sourceLabel("upload")).toBe("Upload");
  });
});

describe("filterPool", () => {
  const now = new Date("2026-11-30T00:00:00Z");
  const row = (over: Partial<PoolCandidate>): PoolCandidate => ({
    candidateId: "c",
    fullName: "Jane Doe",
    title: "Frontend Lead",
    totalYears: 5.5,
    skills: ["React", "TypeScript"],
    status: "screened",
    lastScore: 80,
    lastScreenedAt: "2026-10-01T00:00:00Z",
    applicationId: "a",
    jobId: "j",
    ...over,
  });

  it("matches every query word against name, title and skills", () => {
    const rows = [row({}), row({ candidateId: "d", fullName: "Bob", title: "Backend", skills: ["Go"] })];
    expect(filterPool(rows, { ...NO_FILTERS, query: "react lead" }, now)).toHaveLength(1);
    expect(filterPool(rows, { ...NO_FILTERS, query: "react go" }, now)).toHaveLength(0);
  });

  it("applies the years, rejected and recency filters; unknown years never pass the years filter", () => {
    const rows = [
      row({ candidateId: "a" }),
      row({ candidateId: "b", totalYears: 2 }),
      row({ candidateId: "c", totalYears: null }),
      row({ candidateId: "d", status: "rejected" }),
      row({ candidateId: "e", lastScreenedAt: "2025-01-01T00:00:00Z" }),
    ];
    const ids = (f: Partial<typeof NO_FILTERS>) => filterPool(rows, { ...NO_FILTERS, ...f }, now).map((r) => r.candidateId);
    expect(ids({ minYears: true })).toEqual(["a", "d", "e"]);
    expect(ids({ notRejected: true })).not.toContain("d");
    expect(ids({ activeRecently: true })).toEqual(["a", "b", "c", "d"]);
  });
});

describe("markCurrent", () => {
  const price = (model: string, effectiveFrom: string): PricingRow => ({
    model,
    effectiveFrom,
    inputPerMtokUsd: 1,
    outputPerMtokUsd: 2,
    cachedInputPerMtokUsd: null,
    cacheWritePerMtokUsd: null,
  });

  it("flags, per model, the latest row that is not in the future", () => {
    const rows = markCurrent(
      [price("a", "2026-12-01"), price("a", "2026-11-01"), price("a", "2026-01-01"), price("b", "2027-01-01")],
      "2026-11-30",
    );
    expect(rows.map((r) => [r.model, r.effectiveFrom, r.current])).toEqual([
      ["a", "2026-12-01", false],
      ["a", "2026-11-01", true],
      ["a", "2026-01-01", false],
      ["b", "2027-01-01", false],
    ]);
  });
});

describe("searchTalentPool", () => {
  const respond = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("reports the not-yet-built endpoint as unavailable instead of failing", async () => {
    await expect(searchTalentPool({ query: "react" }, respond(404, {}))).rejects.toBeInstanceOf(
      TalentSearchUnavailableError,
    );
  });

  it("returns hits and surfaces server errors", async () => {
    expect(await searchTalentPool({ query: "react" }, respond(200, { items: [{ candidateId: "c" }] }))).toHaveLength(1);
    await expect(searchTalentPool({ query: "react" }, respond(500, { error: "boom" }))).rejects.toThrow("boom");
  });
});
