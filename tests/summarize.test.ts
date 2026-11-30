import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeStructured } = vi.hoisted(() => ({ invokeStructured: vi.fn() }));
vi.mock("@/lib/llm/structured", () => ({ invokeStructured }));

import {
  buildSummarySystemPrompt,
  buildSummaryUserPrompt,
  summarizeApplication,
} from "@/lib/screening/summarize";

const selection = { provider: "openai", model: "gpt-4o-mini" } as const;
const criteria = [
  { label: "React", kind: "must", rating: 5, rationale: "Four years of React.", tags: ["exp-1", "skills"] },
  { label: "Kubernetes", kind: "nice", rating: 1, rationale: "No evidence.", tags: [] },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("summarizeApplication", () => {
  it("makes one summary call with the cited tags in the prompt and returns trimmed bullets", async () => {
    invokeStructured.mockResolvedValue({
      data: { strengths: ["  Strong React [exp-1]  ", ""], concerns: ["No Kubernetes"], fit: " Moderate " },
      usage: null,
    });

    const out = await summarizeApplication({
      criteria,
      gated: false,
      gateReasons: [],
      selection,
      runId: "run-1",
      applicationId: "app-1",
    });

    expect(out).toEqual({ strengths: ["Strong React [exp-1]"], concerns: ["No Kubernetes"], fit: "moderate" });
    const call = invokeStructured.mock.calls[0][0] as { user: string; ctx: Record<string, unknown> };
    expect(call.ctx).toMatchObject({ operation: "summary", selection, runId: "run-1", applicationId: "app-1" });
    expect(call.user).toContain("exp-1, skills");
    expect(call.user).toContain("Evidence: none.");
  });

  it("returns null instead of throwing when the call fails", async () => {
    invokeStructured.mockRejectedValue(new Error("down"));
    await expect(
      summarizeApplication({ criteria, gated: false, gateReasons: [], selection }),
    ).resolves.toBeNull();
  });

  it("caps each list at 5 bullets", async () => {
    const many = Array.from({ length: 9 }, (_, i) => `s${i}`);
    invokeStructured.mockResolvedValue({ data: { strengths: many, concerns: many, fit: "strong" }, usage: null });
    const out = await summarizeApplication({ criteria, gated: false, gateReasons: [], selection });
    expect(out?.strengths).toHaveLength(5);
    expect(out?.concerns).toHaveLength(5);
  });

  it("keeps the narrative and drops the fit when the model returns anything but strong, moderate or weak", async () => {
    for (const fit of ["great", "", "STRONG fit"]) {
      invokeStructured.mockResolvedValue({ data: { strengths: ["s"], concerns: [], fit }, usage: null });
      const out = await summarizeApplication({ criteria, gated: false, gateReasons: [], selection });
      expect(out).toEqual({ strengths: ["s"], concerns: [], fit: null });
    }
  });

  it("does not fail the summary when the model leaves the fit out", async () => {
    invokeStructured.mockResolvedValue({ data: { strengths: ["s"], concerns: [] }, usage: null });
    const out = await summarizeApplication({ criteria, gated: false, gateReasons: [], selection });
    expect(out).toEqual({ strengths: ["s"], concerns: [], fit: null });
  });
});

describe("summary prompts", () => {
  it("mentions the gate and its reasons", () => {
    const user = buildSummaryUserPrompt({ criteria, gated: true, gateReasons: ["5 companies, more than the allowed 3"] });
    expect(user).toContain("gated");
    expect(user).toContain("5 companies");
  });

  it("forbids protected traits and never recommends or restates a score", () => {
    const system = buildSummarySystemPrompt();
    expect(system).toContain("RA 10911");
    expect(system).toMatch(/civil status/);
    expect(system).toMatch(/do not restate a score/);
    expect(system).not.toMatch(/minAge|maxAge|Age range/i);
  });
});
