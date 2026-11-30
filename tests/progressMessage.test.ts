import { describe, expect, it } from "vitest";
import type { RunProgress } from "@/lib/screening/pollRun";
import { FINISHING_MESSAGE, progressMessage } from "@/lib/screening/progressMessage";

const progress = (over: Partial<RunProgress> = {}): RunProgress => ({
  status: "running",
  total: 4,
  completed: 1,
  failed: 0,
  error: null,
  files: [],
  ...over,
});

describe("progressMessage", () => {
  it("talks about uploading until the run has started, then keeps changing", () => {
    const first = progressMessage(null, 0);
    expect(first).toMatch(/uploading/i);
    expect(progressMessage(progress({ status: "queued", completed: 0 }), 1)).not.toBe(first);
  });

  it("cycles through the working messages while files are still being screened", () => {
    const seen = new Set([0, 1, 2, 3, 4].map((tick) => progressMessage(progress(), tick)));
    expect(seen.size).toBe(4);
    expect(seen.has(FINISHING_MESSAGE)).toBe(false);
  });

  it("says the report is being prepared once every file is settled or the run is done", () => {
    expect(progressMessage(progress({ completed: 3, failed: 1 }), 7)).toBe(FINISHING_MESSAGE);
    expect(progressMessage(progress({ status: "done", completed: 4 }), 0)).toBe(FINISHING_MESSAGE);
  });
});
