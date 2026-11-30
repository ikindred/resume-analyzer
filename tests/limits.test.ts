import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_RESUME_BYTES,
  MAX_RESUME_FILES,
  getScreeningConcurrency,
} from "@/lib/ingest/limits";

describe("limits", () => {
  beforeEach(() => {
    delete process.env.SCREENING_CONCURRENCY;
  });

  it("exposes the batch limits", () => {
    expect(MAX_RESUME_FILES).toBe(25);
    expect(MAX_RESUME_BYTES).toBe(5 * 1024 * 1024);
  });

  it.each<[string | undefined, number]>([
    [undefined, 4],
    ["", 4],
    ["   ", 4],
    ["abc", 4],
    ["2.5", 4],
    ["0", 1],
    ["-3", 1],
    ["1", 1],
    [" 3 ", 3],
    ["8", 8],
    ["99", 8],
  ])("SCREENING_CONCURRENCY=%j → %i", (raw, expected) => {
    expect(getScreeningConcurrency(raw)).toBe(expected);
  });

  it("reads the environment when no argument is given", () => {
    process.env.SCREENING_CONCURRENCY = "6";
    expect(getScreeningConcurrency()).toBe(6);
  });
});
