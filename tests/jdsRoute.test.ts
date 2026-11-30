import { beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import * as route from "@/app/api/jds/route";

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("/api/jds", () => {
  it("is read-only: jobs are created only through the Jobs module", () => {
    expect(Object.keys(route).filter((key) => ["POST", "PUT", "PATCH", "DELETE"].includes(key))).toEqual([]);
  });

  it("lists saved job descriptions", async () => {
    query.mockResolvedValue({ rows: [{ id: "job-1", title: "Frontend" }] });
    const res = await route.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [{ id: "job-1", title: "Frontend" }] });
  });

  it("500s without leaking the error", async () => {
    query.mockRejectedValue(new Error("connection refused"));
    const res = await route.GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("connection refused");
  });
});
