import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: vi.fn() }));

import { middleware } from "@/middleware";
import { updateSession } from "@/lib/supabase/middleware";

const request = (path: string) => new NextRequest(`https://app.example.com${path}`);

const session = (claims: { sub: string; email?: string } | null) =>
  vi.mocked(updateSession).mockResolvedValue({ response: NextResponse.next(), claims });

const location = (res: Response) => new URL(res.headers.get("location") ?? "http://none");

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abc.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_x");
  vi.stubEnv("AUTH_ALLOWED_EMAILS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("login gate", () => {
  it("sends a visitor without a session to /login and remembers where they were going", async () => {
    session(null);
    const res = await middleware(request("/jobs/abc?runId=1"));
    expect(res.status).toBe(307);
    expect(location(res).pathname).toBe("/login");
    expect(location(res).searchParams.get("next")).toBe("/jobs/abc?runId=1");
    expect(location(res).searchParams.get("error")).toBeNull();
  });

  it("answers 401 JSON, never a redirect, to an API call without a session", async () => {
    session(null);
    const res = await middleware(request("/api/candidates/123"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Sign in to continue." });
  });

  it("lets a signed-in user through, pages and API alike", async () => {
    session({ sub: "u1", email: "me@x.com" });
    expect((await middleware(request("/jobs"))).status).toBe(200);
    expect((await middleware(request("/api/runs"))).status).toBe(200);
  });

  it("keeps the login page and sign-out reachable without a session", async () => {
    session(null);
    expect((await middleware(request("/login"))).status).toBe(200);
    expect((await middleware(request("/auth/signout"))).status).toBe(200);
  });
});

describe("allowlist", () => {
  beforeEach(() => vi.stubEnv("AUTH_ALLOWED_EMAILS", "me@x.com"));

  it("lets an allowed email in, whatever the case", async () => {
    session({ sub: "u1", email: "ME@x.com" });
    expect((await middleware(request("/jobs"))).status).toBe(200);
  });

  it("turns a signed-in stranger away: forbidden on pages, 403 on the API", async () => {
    session({ sub: "u2", email: "stranger@x.com" });

    const page = await middleware(request("/talent-pool"));
    expect(page.status).toBe(307);
    expect(location(page).pathname).toBe("/login");
    expect(location(page).searchParams.get("error")).toBe("forbidden");

    const api = await middleware(request("/api/talent-pool/search"));
    expect(api.status).toBe(403);
  });
});

describe("missing Supabase env", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
  });

  it("fails closed in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await middleware(request("/jobs"));
    expect(res.status).toBe(503);
    expect(updateSession).not.toHaveBeenCalled();
  });

  it("lets local development through without a login", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect((await middleware(request("/jobs"))).status).toBe(200);
    expect(updateSession).not.toHaveBeenCalled();
  });
});
