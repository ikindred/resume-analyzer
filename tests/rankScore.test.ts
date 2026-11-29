import { describe, expect, it } from "vitest";
import {
  compareRanked,
  computeRankScore,
  mustHaveAverage,
  type Rankable,
} from "@/lib/scoring/rankScore";

describe("computeRankScore", () => {
  it("scores 100 for all fives and 0 for all ones", () => {
    expect(computeRankScore([{ rating: 5, weight: 5, kind: "must" }]).score).toBe(100);
    expect(computeRankScore([{ rating: 1, weight: 2, kind: "nice" }]).score).toBe(0);
  });

  it("weights ratings by requirement weight", () => {
    const { score } = computeRankScore([
      { rating: 5, weight: 4, kind: "nice" }, // 1.0 * 4
      { rating: 1, weight: 1, kind: "nice" }, // 0.0 * 1
    ]);
    expect(score).toBe(80);
  });

  it("rounds to one decimal", () => {
    const { score } = computeRankScore([
      { rating: 4, weight: 1, kind: "nice" },
      { rating: 2, weight: 2, kind: "nice" },
    ]);
    // (0.75*1 + 0.25*2) / 3 = 0.41666...
    expect(score).toBe(41.7);
  });

  it("gates on a must-have rated 2 or lower, but not 3", () => {
    expect(computeRankScore([{ rating: 2, weight: 5, kind: "must" }]).gated).toBe(true);
    expect(computeRankScore([{ rating: 1, weight: 5, kind: "must" }]).gated).toBe(true);
    expect(computeRankScore([{ rating: 3, weight: 5, kind: "must" }]).gated).toBe(false);
  });

  it("does not gate on a low rating of a non-must requirement", () => {
    expect(computeRankScore([{ rating: 1, weight: 2, kind: "nice" }]).gated).toBe(false);
  });

  it("gates when a facts gate failed", () => {
    const scores = [{ rating: 5, weight: 5, kind: "must" }];
    expect(computeRankScore(scores, { factsGateFailed: true }).gated).toBe(true);
    expect(computeRankScore(scores, { factsGateFailed: false }).gated).toBe(false);
  });

  it("has no NaN for an empty list", () => {
    expect(computeRankScore([])).toEqual({ score: 0, gated: false, mustHaveAvg: null });
  });

  it("reports the must-have average", () => {
    const scores = [
      { rating: 4, weight: 5, kind: "must" },
      { rating: 2, weight: 5, kind: "must" },
      { rating: 5, weight: 2, kind: "nice" },
    ];
    expect(mustHaveAverage(scores)).toBe(3);
    expect(computeRankScore(scores).mustHaveAvg).toBe(3);
  });
});

describe("compareRanked", () => {
  const base: Rankable = {
    id: "a",
    gated: false,
    score: 50,
    mustHaveAvg: 3,
    createdAt: "2026-01-01T00:00:00Z",
  };
  const make = (over: Partial<Rankable>): Rankable => ({ ...base, ...over });

  it("puts non-gated before gated, even with a lower score", () => {
    const sorted = [make({ id: "g", gated: true, score: 99 }), make({ id: "n", score: 10 })].sort(
      compareRanked,
    );
    expect(sorted.map((r) => r.id)).toEqual(["n", "g"]);
  });

  it("orders by score desc, then must-have average desc, then created_at asc, then id", () => {
    const rows = [
      make({ id: "d", score: 60, mustHaveAvg: 4, createdAt: "2026-01-02T00:00:00Z" }),
      make({ id: "c", score: 60, mustHaveAvg: 4, createdAt: "2026-01-01T00:00:00Z" }),
      make({ id: "b", score: 60, mustHaveAvg: 5 }),
      make({ id: "a", score: 70, mustHaveAvg: 1 }),
      make({ id: "e", score: 60, mustHaveAvg: 4, createdAt: "2026-01-01T00:00:00Z" }),
    ];
    expect(rows.slice().sort(compareRanked).map((r) => r.id)).toEqual(["a", "b", "c", "e", "d"]);
  });

  it("gives the same order for any permutation of the input", () => {
    const rows = [
      make({ id: "1", score: 55 }),
      make({ id: "2", score: 55 }),
      make({ id: "3", score: 80, gated: true }),
      make({ id: "4", score: 90 }),
      make({ id: "5", score: 55, mustHaveAvg: 5 }),
    ];
    const expected = rows.slice().sort(compareRanked).map((r) => r.id);
    const permutations = [
      rows.slice().reverse(),
      [rows[2], rows[4], rows[0], rows[3], rows[1]],
      [rows[3], rows[1], rows[4], rows[2], rows[0]],
    ];
    permutations.forEach((p) => expect(p.sort(compareRanked).map((r) => r.id)).toEqual(expected));
  });

  it("treats a missing must-have average as 0", () => {
    const sorted = [make({ id: "x", mustHaveAvg: null }), make({ id: "y", mustHaveAvg: 1 })].sort(
      compareRanked,
    );
    expect(sorted.map((r) => r.id)).toEqual(["y", "x"]);
  });
});
