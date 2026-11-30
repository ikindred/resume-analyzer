import { describe, expect, it } from "vitest";
import {
  ANCHOR_EVIDENCE_CHARS,
  ANCHOR_LIMIT,
  buildAnchorSection,
  fetchAnchors,
  isCalibrationOn,
} from "@/lib/screening/calibration";
import { fakeDb, type RowHandler } from "./helpers/fakeDb";

describe("isCalibrationOn", () => {
  it("is off unless CALIBRATION is 'on' (any case, trimmed)", () => {
    expect(isCalibrationOn({})).toBe(false);
    expect(isCalibrationOn({ CALIBRATION: "off" })).toBe(false);
    expect(isCalibrationOn({ CALIBRATION: "true" })).toBe(false);
    expect(isCalibrationOn({ CALIBRATION: " ON " })).toBe(true);
  });
});

describe("buildAnchorSection", () => {
  it("is empty without anchors, so the judge prompt stays byte-identical when calibration is off", () => {
    expect(buildAnchorSection([])).toBe("");
  });

  it("lists each anchor as evidence -> rating and tells the judge not to cite or copy them", () => {
    const section = buildAnchorSection([
      { label: "React experience", rating: 4, evidence: ["Built React apps.", "Led a UI team."] },
      { label: "React", rating: 2, evidence: ["Used React once."] },
    ]);

    expect(section).toContain("Example 1");
    expect(section).toContain('requirement: "React experience"');
    expect(section).toContain('Evidence: "Built React apps." / "Led a UI team."');
    expect(section).toContain("Rating: 4");
    expect(section).toContain("Example 2");
    expect(section).toMatch(/never cite an example/);
    expect(section).toMatch(/OTHER candidates/);
  });

  it("clips long evidence and collapses whitespace", () => {
    const section = buildAnchorSection([{ label: "x", rating: 3, evidence: [`${"a ".repeat(500)}\n\n end`] }]);
    const evidence = section.split("Evidence: ")[1].split("\n")[0];
    expect(evidence.length).toBeLessThanOrEqual(ANCHOR_EVIDENCE_CHARS + 4);
    expect(evidence).not.toContain("\n");
  });

  it("is deterministic and never asks about protected traits", () => {
    const anchors = [{ label: "AWS", rating: 5, evidence: ["Ran AWS infra."] }];
    expect(buildAnchorSection(anchors)).toBe(buildAnchorSection(anchors));
    expect(buildAnchorSection(anchors)).not.toMatch(/\b(age|gender|religion|marital|civil status)\b/i);
  });
});

describe("fetchAnchors", () => {
  const anchorRow = (n: number, over: Record<string, unknown> = {}) => ({
    rating: 5 - n,
    evidence_chunk_ids: [String(n * 10)],
    label: `Req ${n}`,
    resume_id: `resume-${n}`,
    ...over,
  });
  // Resume 2 has lost its chunks (purged), so its anchor has no evidence text.
  const chunkFor: RowHandler = (call) => {
    const resumeId = String(call.values[0]);
    const n = Number(resumeId.split("-")[1]);
    return n === 2
      ? []
      : [{ id: String(n * 10), section: "experience", ordinal: 1, content: `text of ${resumeId}`, meta: null }];
  };

  const handler =
    (rows: unknown[]): RowHandler =>
    (call, index) =>
      call.text.includes("FROM job_requirements q") ? rows : chunkFor(call, index);

  it("selects similar, recruiter-rated, other-application scores in a deterministic order", async () => {
    const { db, calls } = fakeDb(handler([anchorRow(1)]));

    await fetchAnchors(db, { requirementId: "req-1", applicationId: "app-1" });

    const query = calls[0];
    expect(query.values).toEqual(["req-1", "app-1"]);
    expect(query.text).toContain("a.recruiter_rating IS NOT NULL");
    expect(query.text).toContain("a.id <> $2");
    expect(query.text).toContain("< 0.15");
    expect(query.text).toContain("cardinality(cs.evidence_chunk_ids) > 0");
    expect(query.text).toMatch(/ORDER BY \(q2\.embedding <=> q\.embedding\), a\.updated_at DESC, a\.id/);
  });

  it("returns at most two anchors with the cited text, skipping one whose evidence is gone", async () => {
    const { db } = fakeDb(handler([anchorRow(1), anchorRow(2), anchorRow(3), anchorRow(4)]));

    const anchors = await fetchAnchors(db, { requirementId: "req-1", applicationId: "app-1" });

    expect(anchors).toHaveLength(ANCHOR_LIMIT);
    expect(anchors).toEqual([
      { label: "Req 1", rating: 4, evidence: ["text of resume-1"] },
      { label: "Req 3", rating: 2, evidence: ["text of resume-3"] },
    ]);
  });

  it("returns nothing when no past score qualifies, and skips rows without a resume", async () => {
    expect(await fetchAnchors(fakeDb(handler([])).db, { requirementId: "r", applicationId: "a" })).toEqual([]);
    const orphan = fakeDb(handler([anchorRow(1, { resume_id: null })]));
    expect(await fetchAnchors(orphan.db, { requirementId: "r", applicationId: "a" })).toEqual([]);
  });
});
