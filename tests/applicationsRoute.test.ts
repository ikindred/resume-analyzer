import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ getPool: vi.fn() }));

import { GET as listApplicationsRoute } from "@/app/api/applications/route";
import { PATCH } from "@/app/api/applications/[id]/route";
import { GET as getCandidateRoute } from "@/app/api/candidates/[id]/route";
import { getPool } from "@/lib/db";
import { fakePool } from "./helpers/fakeDb";

const ID = "11111111-1111-1111-1111-111111111111";

const patch = (id: string, body: unknown) =>
  PATCH(
    new Request(`http://localhost/api/applications/${id}`, {
      method: "PATCH",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: { id } },
  );

function usePool(handler: Parameters<typeof fakePool>[0]) {
  const fake = fakePool(handler);
  vi.mocked(getPool).mockReturnValue(fake.pool);
  return fake;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PATCH /api/applications/:id", () => {
  it("updates status and rating", async () => {
    usePool(() => [
      {
        id: ID,
        candidate_id: "c1",
        job_description_id: "j1",
        status: "shortlisted",
        rank_score: 80,
        gated: false,
        recruiter_rating: 4,
        updated_at: new Date("2026-11-29T00:00:00Z"),
      },
    ]);

    const res = await patch(ID, { status: "shortlisted", recruiterRating: 4 });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { application: { status: string; recruiterRating: number } };
    expect(body.application).toMatchObject({ status: "shortlisted", recruiterRating: 4 });
  });

  it("404s for an unknown application", async () => {
    usePool(() => []);
    expect((await patch(ID, { status: "offer" })).status).toBe(404);
  });

  it.each([
    ["an invalid id", "not-a-uuid", { status: "offer" }],
    ["an unknown status", ID, { status: "hired" }],
    ["a rating below 1", ID, { recruiterRating: 0 }],
    ["a rating above 5", ID, { recruiterRating: 6 }],
    ["a fractional rating", ID, { recruiterRating: 3.5 }],
    ["an empty body", ID, {}],
    ["an unknown field", ID, { status: "offer", rankScore: 100 }],
    ["malformed JSON", ID, "{not json"],
  ])("400s for %s without touching the database", async (_label, id, body) => {
    const { calls } = usePool(() => []);
    expect((await patch(id, body)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("accepts null to clear the rating", async () => {
    const { calls } = usePool(() => [{ id: ID }]);
    expect((await patch(ID, { recruiterRating: null })).status).toBe(200);
    expect(calls[0].values).toEqual([ID, null]);
  });
});

describe("GET /api/applications", () => {
  it("requires a valid jobId", async () => {
    usePool(() => []);
    const res = await listApplicationsRoute(new Request("http://localhost/api/applications"));
    expect(res.status).toBe(400);
  });

  it("returns masked contact details only", async () => {
    usePool(() => [
      {
        id: ID,
        candidate_id: "c1",
        full_name: "Jane Doe",
        email: "jane.doe@example.com",
        phone: "+63 917 123 4567",
        status: "screened",
        rank_score: 90,
        gated: false,
        recruiter_rating: null,
        source: "upload",
        created_at: new Date("2026-11-29T00:00:00Z"),
      },
    ]);

    const res = await listApplicationsRoute(
      new Request(`http://localhost/api/applications?jobId=${ID}`),
    );
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(text).toContain("j***@example.com");
    expect(text).not.toContain("jane.doe@example.com");
    expect(text).not.toContain("917 123 4567");
  });
});

describe("GET /api/candidates/:id", () => {
  const get = (id: string) =>
    getCandidateRoute(new Request(`http://localhost/api/candidates/${id}`), { params: { id } });

  it("returns the full contact details, uncached", async () => {
    usePool(() => [{ id: ID, full_name: "Jane Doe", email: "jane.doe@example.com", phone: "0917" }]);

    const res = await get(ID);

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as { candidate: { email: string } };
    expect(body.candidate.email).toBe("jane.doe@example.com");
  });

  it("404s for an unknown candidate and 400s for a bad id", async () => {
    usePool(() => []);
    expect((await get(ID)).status).toBe(404);
    expect((await get("nope")).status).toBe(400);
  });
});
