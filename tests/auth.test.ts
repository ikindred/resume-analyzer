import { describe, expect, it } from "vitest";
import { isEmailAllowed, isPublicPath, parseAllowedEmails, safeNextPath } from "@/lib/auth/config";

describe("isPublicPath", () => {
  it("only the login page and the auth endpoints skip the gate", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/auth/signout")).toBe(true);
    ["/", "/jobs", "/api/jobs", "/api/runs", "/login/x", "/loginx", "/authx", "/settings"].forEach((path) =>
      expect(isPublicPath(path), path).toBe(false),
    );
  });
});

describe("allowed emails", () => {
  it("parses a comma list, trimmed and lower-cased, ignoring blanks", () => {
    expect(parseAllowedEmails(" Me@X.com, you@y.com ,, ")).toEqual(["me@x.com", "you@y.com"]);
    expect(parseAllowedEmails("")).toEqual([]);
    expect(parseAllowedEmails(undefined)).toEqual([]);
  });

  it("with an allowlist only those emails pass, whatever the case", () => {
    const allowed = ["me@x.com"];
    expect(isEmailAllowed("ME@x.com", allowed)).toBe(true);
    expect(isEmailAllowed("other@x.com", allowed)).toBe(false);
    expect(isEmailAllowed(undefined, allowed)).toBe(false);
    expect(isEmailAllowed(42, allowed)).toBe(false);
  });

  it("without an allowlist every signed-in user passes (sign-ups must be off)", () => {
    expect(isEmailAllowed("anyone@x.com", [])).toBe(true);
  });
});

describe("safeNextPath", () => {
  it("keeps same-site paths with their query", () => {
    expect(safeNextPath("/jobs")).toBe("/jobs");
    expect(safeNextPath("/jobs/abc?runId=1")).toBe("/jobs/abc?runId=1");
    expect(safeNextPath("/screen?jobId=1")).toBe("/screen?jobId=1");
  });

  it("falls back to /jobs for open redirects, junk and the login page itself", () => {
    [
      undefined,
      null,
      "",
      "jobs",
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/jobs\n//evil",
      "/login",
      "/login?next=/jobs",
    ].forEach((value) => expect(safeNextPath(value), String(value)).toBe("/jobs"));
  });
});
