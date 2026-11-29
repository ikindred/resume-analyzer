import { describe, expect, it } from "vitest";
import { evaluateFactsGates } from "@/lib/scoring/factsGates";

const none = { maxCompanies: null, maxGapMonthsAfterCompany: null };

describe("evaluateFactsGates", () => {
  it("passes everything when no gate is set", () => {
    expect(evaluateFactsGates({ companyCount: 9, gaps: [{ after: "A", months: 60 }] }, none)).toEqual({
      failed: [],
      unknown: [],
    });
  });

  it("fails maxCompanies only when the count is above the limit", () => {
    const criteria = { ...none, maxCompanies: 3 };
    expect(evaluateFactsGates({ companyCount: 3 }, criteria).failed).toEqual([]);
    expect(evaluateFactsGates({ companyCount: 4 }, criteria).failed).toHaveLength(1);
  });

  it("fails maxGapMonthsAfterCompany for each gap above the limit", () => {
    const criteria = { ...none, maxGapMonthsAfterCompany: 6 };
    const result = evaluateFactsGates(
      {
        gaps: [
          { after: "Acme", months: 6 },
          { after: "Globex", months: 8 },
          { after: "", months: 12 },
        ],
      },
      criteria,
    );
    expect(result.failed).toHaveLength(2);
    expect(result.failed[0]).toContain("Globex");
  });

  it("never gates on a fact that could not be computed; reports it as unknown", () => {
    const result = evaluateFactsGates(
      { companyCount: undefined, gaps: null },
      { maxCompanies: 2, maxGapMonthsAfterCompany: 3 },
    );
    expect(result).toEqual({ failed: [], unknown: ["maxCompanies", "maxGapMonthsAfterCompany"] });
  });

  it("tolerates missing facts", () => {
    expect(evaluateFactsGates(null, { maxCompanies: 2, maxGapMonthsAfterCompany: null }).unknown).toEqual([
      "maxCompanies",
    ]);
  });
});
