import { describe, expect, it } from "vitest";
import { buildShortlistCsv } from "@/lib/csvExport";
import { summarizeShortlist } from "@/lib/records/shortlistStats";
import { estimateJudgeCalls } from "@/lib/screening/estimate";
import { narrative, readGates } from "@/lib/screening/summaryView";

describe("narrative", () => {
  it("reads v2 bullet arrays", () => {
    expect(narrative({ strengths: ["a", "b"], concerns: ["c"] })).toEqual({ strengths: ["a", "b"], concerns: ["c"] });
  });

  it("reads v1 strings and tolerates junk", () => {
    expect(narrative({ strengths: " solid ", concerns: "" })).toEqual({ strengths: ["solid"], concerns: [] });
    expect(narrative(null)).toEqual({ strengths: [], concerns: [] });
    expect(narrative({ strengths: [1, "x"] }).strengths).toEqual(["x"]);
  });
});

describe("readGates", () => {
  it("returns stored gate reasons or empty lists", () => {
    expect(readGates({ gates: { failed: ["4 companies, max 3"], unknown: [] } })).toEqual({
      failed: ["4 companies, max 3"],
      unknown: [],
    });
    expect(readGates(undefined)).toEqual({ failed: [], unknown: [] });
  });
});

describe("summarizeShortlist", () => {
  it("counts passed, gated, shortlisted (>= 70 and not gated) and the source split", () => {
    const stats = summarizeShortlist([
      { gated: false, rankScore: 88, source: "upload" },
      { gated: false, rankScore: 70, source: "talent_pool" },
      { gated: false, rankScore: 69.9, source: "upload" },
      { gated: true, rankScore: 95, source: "upload" },
    ]);
    expect(stats).toEqual({ screened: 4, passed: 3, gated: 1, shortlisted: 2, fromUpload: 3, fromPool: 1 });
  });
});

describe("estimateJudgeCalls", () => {
  it("is resumes x requirements, skipping the code-judged experience row", () => {
    const requirements = [{ kind: "must" }, { kind: "must" }, { kind: "yoe" }, { kind: "nice" }];
    expect(estimateJudgeCalls(18, requirements)).toBe(54);
    expect(estimateJudgeCalls(0, requirements)).toBe(0);
  });
});

describe("buildShortlistCsv", () => {
  const item = {
    rank: 1,
    fullName: "Jane, Doe",
    fileName: "jane.pdf",
    rankScore: 88.04,
    gated: false,
    mustMet: 4,
    mustTotal: 4,
    totalYears: 7.2,
    source: "upload",
    status: "interview",
    recommendation: "highly_recommended" as const,
    lacking: { must: [], nice: [], facts: [] },
  };

  it("writes a header and one escaped row per candidate", () => {
    const [header, row] = buildShortlistCsv([item]).split("\n");
    expect(header).toBe(
      "rank,candidateName,fileName,score,recommendation,lackingMustHaves,gated,mustHavesMet,yearsExperience,source,status",
    );
    expect(row).toBe('1,"Jane, Doe",jane.pdf,88.0,Highly recommended,,No,4/4,7.2,upload,interview');
  });

  it("lists what the candidate is lacking next to the recommendation", () => {
    const row = buildShortlistCsv([
      { ...item, recommendation: "for_interview" as const, lacking: { must: ["Python", "NoSQL"], nice: ["AWS"], facts: [] } },
    ]).split("\n")[1];
    expect(row).toContain(",For interview,Python; NoSQL,");
  });

  it("neutralises spreadsheet formulas from applicant-controlled text", () => {
    const row = buildShortlistCsv([{ ...item, fullName: '=HYPERLINK("http://evil")', fileName: "+cmd.pdf", totalYears: null }]).split("\n")[1];
    expect(row).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(row).toContain(",'+cmd.pdf,");
    expect(row).toContain(",No,4/4,,upload");
  });
});
