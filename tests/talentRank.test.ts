import { describe, expect, it } from "vitest";
import {
  DEFAULT_MATCH_MIN_SIM,
  groupByCandidate,
  MAX_RRF,
  normalizeRrf,
  readMatchMinSim,
  scoreJobMatch,
  similarityToScore,
  type ChunkHit,
  type RequirementSimilarity,
} from "@/lib/talent/rank";

const hit = (candidateId: string, chunkId: number, rrf: number): ChunkHit => ({
  candidateId,
  chunkId,
  rrf,
  section: "experience",
  ordinal: chunkId,
  content: `chunk ${chunkId}`,
  meta: null,
});

describe("normalizeRrf", () => {
  it("is the share of the best attainable fused score, clamped to 0-100", () => {
    expect(normalizeRrf(MAX_RRF)).toBe(100);
    expect(normalizeRrf(MAX_RRF / 2)).toBe(50);
    expect(normalizeRrf(0)).toBe(0);
    expect(normalizeRrf(MAX_RRF * 3)).toBe(100);
  });
});

describe("readMatchMinSim", () => {
  it("reads POOL_MATCH_MIN_SIM when it is in (0, 1] and falls back to the default otherwise", () => {
    expect(readMatchMinSim({})).toBe(DEFAULT_MATCH_MIN_SIM);
    expect(readMatchMinSim({ POOL_MATCH_MIN_SIM: "0.5" })).toBe(0.5);
    expect(readMatchMinSim({ POOL_MATCH_MIN_SIM: "abc" })).toBe(DEFAULT_MATCH_MIN_SIM);
    expect(readMatchMinSim({ POOL_MATCH_MIN_SIM: "0" })).toBe(DEFAULT_MATCH_MIN_SIM);
    expect(readMatchMinSim({ POOL_MATCH_MIN_SIM: "2" })).toBe(DEFAULT_MATCH_MIN_SIM);
  });
});

describe("groupByCandidate", () => {
  it("keeps max score, counts matched chunks and returns the best chunk as the snippet", () => {
    const groups = groupByCandidate([hit("a", 1, 0.02), hit("a", 2, 0.03), hit("b", 3, 0.01)], 10);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ candidateId: "a", score: 0.03, matched: 2 });
    expect(groups[0].best.chunkId).toBe(2);
    expect(groups[1]).toMatchObject({ candidateId: "b", matched: 1 });
  });

  it("orders by score, then matched chunks, then candidate id, and honours the limit", () => {
    const hits = [hit("c", 1, 0.02), hit("b", 2, 0.02), hit("b", 3, 0.01), hit("a", 4, 0.02), hit("d", 5, 0.05)];
    expect(groupByCandidate(hits, 10).map((g) => g.candidateId)).toEqual(["d", "b", "a", "c"]);
    expect(groupByCandidate(hits, 2).map((g) => g.candidateId)).toEqual(["d", "b"]);
    expect(groupByCandidate([], 5)).toEqual([]);
  });

  it("breaks an equal-score tie inside one candidate on the lower chunk id", () => {
    const [group] = groupByCandidate([hit("a", 9, 0.02), hit("a", 4, 0.02)], 5);
    expect(group.best.chunkId).toBe(4);
  });
});

describe("scoreJobMatch", () => {
  const sim = (candidateId: string, requirementId: string, value: number, chunkId = 1): RequirementSimilarity => ({
    candidateId,
    requirementId,
    sim: value,
    chunkId,
  });
  const REQS = ["r1", "r2"];

  it("ranks a candidate covering every must-have above one with a higher mean that misses one", () => {
    const matches = scoreJobMatch(
      [
        sim("all", "r1", 0.4),
        sim("all", "r2", 0.4),
        sim("miss", "r1", 0.9),
        sim("miss", "r2", 0.2),
      ],
      REQS,
      0.35,
    );

    expect(matches.map((m) => m.candidateId)).toEqual(["all", "miss"]);
    expect(matches[0]).toMatchObject({ allMet: true, met: 2, total: 2 });
    expect(matches[1]).toMatchObject({ allMet: false, met: 1, total: 2 });
    expect(matches[1].meanSim).toBeCloseTo(0.55);
  });

  it("counts a similarity exactly at the threshold as covered", () => {
    const [match] = scoreJobMatch([sim("a", "r1", 0.35), sim("a", "r2", 0.35)], REQS, 0.35);
    expect(match.allMet).toBe(true);
  });

  it("treats a requirement with no chunk at all as not covered (counts 0 in the mean)", () => {
    const [match] = scoreJobMatch([sim("a", "r1", 0.8)], REQS, 0.35);
    expect(match).toMatchObject({ met: 1, allMet: false });
    expect(match.meanSim).toBeCloseTo(0.4);
  });

  it("keeps the best row per candidate and requirement (several resumes), and the top chunk overall", () => {
    const [match] = scoreJobMatch(
      [sim("a", "r1", 0.3, 10), sim("a", "r1", 0.6, 11), sim("a", "r2", 0.5, 12)],
      REQS,
      0.35,
    );
    expect(match.allMet).toBe(true);
    expect(match.bestChunkId).toBe(11);
  });

  it("ignores requirements that are not being matched, and returns nothing without requirements", () => {
    expect(scoreJobMatch([sim("a", "other", 0.9)], REQS, 0.35)).toEqual([]);
    expect(scoreJobMatch([sim("a", "r1", 0.9)], [], 0.35)).toEqual([]);
  });

  it("is deterministic: equal candidates order by id", () => {
    const rows = [sim("b", "r1", 0.5), sim("a", "r1", 0.5)];
    expect(scoreJobMatch(rows, ["r1"], 0.35).map((m) => m.candidateId)).toEqual(["a", "b"]);
    expect(scoreJobMatch(rows.slice().reverse(), ["r1"], 0.35).map((m) => m.candidateId)).toEqual(["a", "b"]);
  });
});

describe("similarityToScore", () => {
  it("rounds a cosine similarity to a 0-100 score", () => {
    expect(similarityToScore(0.456)).toBe(46);
    expect(similarityToScore(1.2)).toBe(100);
    expect(similarityToScore(-0.2)).toBe(0);
  });
});
