import { describe, expect, it } from "vitest";
import { formatMonths, formatMoney, formatYears, relativeTime } from "@/lib/format";

describe("formatMoney", () => {
  it("shows pesos only when a rate is configured", () => {
    expect(formatMoney(2, 58)).toBe("₱116.00");
    expect(formatMoney(2, null)).toBe("$2.00");
  });

  it("groups thousands and keeps sub-cent costs readable", () => {
    expect(formatMoney(1000, 58)).toBe("₱58,000.00");
    expect(formatMoney(0.0043, null)).toBe("$0.0043");
    expect(formatMoney(0, null)).toBe("$0.00");
  });
});

describe("formatYears / formatMonths", () => {
  it("renders a dash for unknown values", () => {
    expect(formatYears(7.24)).toBe("7.2");
    expect(formatYears(null)).toBe("—");
    expect(formatMonths(4)).toBe("4 mo");
    expect(formatMonths(null)).toBe("—");
  });
});

describe("relativeTime", () => {
  const now = new Date("2026-11-30T12:00:00Z");
  it.each([
    ["2026-11-30T11:59:40Z", "just now"],
    ["2026-11-30T11:15:00Z", "45m ago"],
    ["2026-11-30T10:00:00Z", "2h ago"],
    ["2026-11-27T12:00:00Z", "3d ago"],
    ["2026-03-04T08:00:00Z", "Mar 4, 2026"],
  ])("%s -> %s", (iso, expected) => {
    expect(relativeTime(new Date(iso), now)).toBe(expected);
  });

  it("handles missing and invalid dates", () => {
    expect(relativeTime(null)).toBe("Never");
    expect(relativeTime("not a date")).toBe("Never");
  });
});
