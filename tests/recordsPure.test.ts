import { describe, expect, it } from "vitest";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import {
  hashEmail,
  normalizeEmail,
  normalizeName,
  normalizePhone,
  sha256Hex,
} from "@/lib/records/identity";
import { maskEmail, maskPhone, redactContactForClient } from "@/lib/records/mask";
import { getRetentionMonths, laterDate, retainUntil } from "@/lib/records/retention";

describe("identity", () => {
  it("sha256Hex matches the known digest of 'abc'", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes sha256(lower(trim(email))) so case and spaces never create a duplicate", () => {
    expect(hashEmail("  Jane@Example.COM ")).toBe(sha256Hex("jane@example.com"));
    expect(hashEmail("jane@example.com")).toBe(hashEmail("JANE@EXAMPLE.COM"));
  });

  it("returns null/'' for anything that is not an email", () => {
    for (const bad of ["", "   ", "jane", "jane@", "@example.com", "a b@example.com", null, undefined]) {
      expect(hashEmail(bad)).toBeNull();
      expect(normalizeEmail(bad)).toBe("");
    }
  });

  it("normalizes names and phones; short phones are too weak to identify anyone", () => {
    expect(normalizeName("  Jane   DOE ")).toBe("jane doe");
    expect(normalizePhone("+63 917-123-4567")).toBe("639171234567");
    expect(normalizePhone("12345")).toBe("");
    expect(normalizePhone(undefined)).toBe("");
  });
});

describe("retention", () => {
  it("adds months and clamps to the end of a shorter month", () => {
    expect(retainUntil(new Date("2026-11-29T10:00:00Z"), 12)).toBe("2027-11-29");
    expect(retainUntil(new Date("2026-01-31T00:00:00Z"), 1)).toBe("2026-02-28");
    expect(retainUntil(new Date("2024-01-31T00:00:00Z"), 1)).toBe("2024-02-29");
    expect(retainUntil(new Date("2026-12-15T00:00:00Z"), 1)).toBe("2027-01-15");
  });

  it("laterDate extends retention and never shortens it", () => {
    expect(laterDate("2027-01-01", "2026-06-01")).toBe("2027-01-01");
    expect(laterDate("2026-06-01", "2027-01-01")).toBe("2027-01-01");
    expect(laterDate(null, "2027-01-01")).toBe("2027-01-01");
    expect(laterDate("2027-01-01", null)).toBe("2027-01-01");
    expect(laterDate(null, null)).toBeNull();
  });

  it("reads RETENTION_MONTHS, clamped to 1-120, default 12", () => {
    expect(getRetentionMonths({})).toBe(12);
    expect(getRetentionMonths({ RETENTION_MONTHS: "6" })).toBe(6);
    expect(getRetentionMonths({ RETENTION_MONTHS: "0" })).toBe(1);
    expect(getRetentionMonths({ RETENTION_MONTHS: "999" })).toBe(120);
    expect(getRetentionMonths({ RETENTION_MONTHS: "abc" })).toBe(12);
  });
});

describe("mask", () => {
  it("masks email and phone for list responses", () => {
    expect(maskEmail("jane.doe@example.com")).toBe("j***@example.com");
    expect(maskEmail("")).toBe("");
    expect(maskEmail("not-an-email")).toBe("***");
    expect(maskPhone("+63 917 123 4567")).toBe("***67");
    expect(maskPhone("")).toBe("");
  });

  it("blanks contact on the client copy without touching the original", () => {
    const original = {
      candidateName: "Jane Doe",
      contactInfo: { email: "jane@example.com", phone: "0917", location: "Manila" },
    } as unknown as ResumeAnalysis;

    const redacted = redactContactForClient(original);

    expect(redacted.contactInfo).toEqual({ email: "", phone: "", location: "" });
    expect(redacted.candidateName).toBe("Jane Doe");
    expect(original.contactInfo.email).toBe("jane@example.com");
  });
});
