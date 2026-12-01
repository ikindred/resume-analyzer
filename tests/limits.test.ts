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
    [undefined, 8],
    ["", 8],
    ["   ", 8],
    ["abc", 8],
    ["2.5", 8],
    ["0", 1],
    ["-3", 1],
    ["1", 1],
    [" 3 ", 3],
    ["16", 16],
    ["99", 16],
  ])("SCREENING_CONCURRENCY=%j → %i", (raw, expected) => {
    expect(getScreeningConcurrency(raw)).toBe(expected);
  });

  it("reads the environment when no argument is given", () => {
    process.env.SCREENING_CONCURRENCY = "6";
    expect(getScreeningConcurrency()).toBe(6);
  });
});
