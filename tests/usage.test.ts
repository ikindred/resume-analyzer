import type { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import { GET } from "@/app/api/usage/route";
import { buildWhere, getUsageReport } from "@/lib/llm/usageReport";

const RUN_ID = "123e4567-e89b-42d3-a456-426614174000";

/** One row carrying every column, so each of the four report queries can map it. */
const ROW = {
  operation: "judge",
  provider: "anthropic",
  model: "claude-sonnet-5-5",
  month: "2026-11",
  calls: "2",
  input_tokens: "3000",
  output_tokens: "400",
  cached_input_tokens: "1000",
  cache_write_input_tokens: "200",
  cost_usd: "0.5",
  unpriced_calls: "1",
};

const get = (qs = "") => GET(new Request(`http://localhost/api/usage${qs}`));

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue({ rows: [ROW] });
});

afterEach(() => vi.restoreAllMocks());

describe("buildWhere", () => {
  it("has no clause without filters", () => {
    expect(buildWhere({})).toEqual({ where: "", params: [] });
  });

  it("numbers parameters in order and treats a date-only `to` as the whole day", () => {
    const { where, params } = buildWhere({ runId: RUN_ID, from: "2026-11-01", to: "2026-11-30" });
    expect(where).toBe(
      "WHERE run_id = $1::uuid AND created_at >= $2::timestamptz AND created_at < ($3::date + 1)",
    );
    expect(params).toEqual([RUN_ID, "2026-11-01", "2026-11-30"]);
  });

  it("uses an inclusive bound for a `to` timestamp", () => {
    expect(buildWhere({ to: "2026-11-30T10:00:00Z" }).where).toBe(
      "WHERE created_at <= $1::timestamptz",
    );
  });
});

describe("getUsageReport", () => {
  it("maps rows to numbers across totals, operation, model and month", async () => {
    const report = await getUsageReport({}, { query } as unknown as Pool);

    const aggregate = {
      calls: 2,
      inputTokens: 3000,
      outputTokens: 400,
      cachedInputTokens: 1000,
      cacheWriteInputTokens: 200,
      costUsd: 0.5,
      unpricedCalls: 1,
    };
    expect(report.totals).toEqual(aggregate);
    expect(report.byOperation).toEqual([{ operation: "judge", ...aggregate }]);
    expect(report.byModel).toEqual([
      { provider: "anthropic", model: "claude-sonnet-5-5", ...aggregate },
    ]);
    expect(report.byMonth).toEqual([{ month: "2026-11", ...aggregate }]);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("returns zeros when the ledger is empty", async () => {
    query.mockResolvedValue({ rows: [] });
    const report = await getUsageReport({}, { query } as unknown as Pool);
    expect(report.totals.calls).toBe(0);
    expect(report.totals.costUsd).toBe(0);
    expect(report.byOperation).toEqual([]);
  });
});

describe("GET /api/usage", () => {
  it("400s on a malformed runId or date without touching the database", async () => {
    const badRun = await get("?runId=nope");
    expect(badRun.status).toBe(400);
    expect(((await badRun.json()) as { error: string }).error).toBe("Invalid query.");
    expect((await get("?from=yesterday")).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("filters by run and returns the report", async () => {
    const res = await get(`?runId=${RUN_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { totals: { costUsd: number } };
    expect(body.totals.costUsd).toBe(0.5);
    for (const call of query.mock.calls) {
      expect(call[1]).toEqual([RUN_ID]);
      expect(String(call[0])).toContain("WHERE run_id = $1::uuid");
    }
  });

  it("queries everything when no filter is given", async () => {
    await get();
    expect(query.mock.calls[0][1]).toEqual([]);
    expect(String(query.mock.calls[0][0])).not.toMatch(/llm_usage\s+WHERE/);
  });

  it("500s with a generic message when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockRejectedValue(new Error("connection refused at 10.0.0.5"));
    const res = await get();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("10.0.0.5");
  });
});
