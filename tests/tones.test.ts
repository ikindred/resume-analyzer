import { describe, expect, it } from "vitest";
import { cx } from "@/lib/ui/cx";
import {
  clampPercent,
  kindLabel,
  kindTone,
  ratingDotClass,
  statusLabel,
  statusTone,
} from "@/lib/ui/tones";

describe("tones", () => {
  it("maps every pipeline status to a tone and a label", () => {
    expect(statusTone("shortlisted")).toBe("ok");
    expect(statusTone("interview")).toBe("info");
    expect(statusTone("rejected")).toBe("danger");
    expect(statusTone("screened")).toBe("neutral");
    expect(statusLabel("offer")).toBe("Offer");
  });

  it("falls back for an unknown status instead of throwing", () => {
    expect(statusTone("archived")).toBe("neutral");
    expect(statusLabel("archived")).toBe("archived");
  });

  it("styles requirement kinds and keeps a readable label", () => {
    expect(kindTone("must")).toBe("accent");
    expect(kindTone("soft")).toBe("gate");
    expect(kindTone("unknown")).toBe("neutral");
    expect(kindLabel("yoe")).toBe("Experience");
    expect(kindLabel("nice")).toBe("Nice");
  });

  it("colors rating dots: empty, teal, and amber for ratings of 2 or lower", () => {
    expect(ratingDotClass(4, 5)).toBe("bg-track");
    expect(ratingDotClass(4, 4)).toBe("bg-accent");
    expect(ratingDotClass(2, 2)).toBe("bg-gate");
    expect(ratingDotClass(3, 1)).toBe("bg-accent");
  });

  it("clamps percentages and joins classes", () => {
    expect(clampPercent(-5)).toBe(0);
    expect(clampPercent(140)).toBe(100);
    expect(clampPercent(72)).toBe(72);
    expect(cx("a", false, undefined, "b")).toBe("a b");
  });
});
