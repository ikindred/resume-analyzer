import type { Pool } from "pg";
import { getPool } from "@/lib/db";

export interface UsageFilter {
  runId?: string;
  /** ISO date or timestamp, inclusive. */
  from?: string;
  /** ISO date (whole day included) or timestamp, inclusive. */
  to?: string;
}

export interface UsageAggregate {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  costUsd: number;
  /** Calls with no matching `model_pricing` row (cost_usd is NULL, excluded from costUsd). */
  unpricedCalls: number;
}

export interface UsageReport {
  totals: UsageAggregate;
  byOperation: Array<{ operation: string } & UsageAggregate>;
  byModel: Array<{ provider: string; model: string } & UsageAggregate>;
  byMonth: Array<{ month: string } & UsageAggregate>;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Pure: builds the WHERE clause and its parameters. */
export function buildWhere(filter: UsageFilter): { where: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.runId) {
    params.push(filter.runId);
    clauses.push(`run_id = $${params.length}::uuid`);
  }
  if (filter.from) {
    params.push(filter.from);
    clauses.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (filter.to) {
    params.push(filter.to);
    const n = params.length;
    clauses.push(
      DATE_ONLY.test(filter.to)
        ? `created_at < ($${n}::date + 1)`
        : `created_at <= $${n}::timestamptz`,
    );
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

const AGGREGATES = `
  COUNT(*)::float8 AS calls,
  COALESCE(SUM(input_tokens), 0)::float8 AS input_tokens,
  COALESCE(SUM(output_tokens), 0)::float8 AS output_tokens,
  COALESCE(SUM(cached_input_tokens), 0)::float8 AS cached_input_tokens,
  COALESCE(SUM(cache_write_input_tokens), 0)::float8 AS cache_write_input_tokens,
  COALESCE(SUM(cost_usd), 0)::float8 AS cost_usd,
  COUNT(*) FILTER (WHERE cost_usd IS NULL)::float8 AS unpriced_calls`;

interface AggregateRow {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  cost_usd: number;
  unpriced_calls: number;
}

function toAggregate(row: AggregateRow | undefined): UsageAggregate {
  return {
    calls: Number(row?.calls ?? 0),
    inputTokens: Number(row?.input_tokens ?? 0),
    outputTokens: Number(row?.output_tokens ?? 0),
    cachedInputTokens: Number(row?.cached_input_tokens ?? 0),
    cacheWriteInputTokens: Number(row?.cache_write_input_tokens ?? 0),
    costUsd: Number(row?.cost_usd ?? 0),
    unpricedCalls: Number(row?.unpriced_calls ?? 0),
  };
}

export async function getUsageReport(
  filter: UsageFilter,
  pool: Pool = getPool(),
): Promise<UsageReport> {
  const { where, params } = buildWhere(filter);
  const grouped = (select: string, groupBy: string, orderBy: string) =>
    pool.query<AggregateRow & Record<string, string>>(
      `SELECT ${select}, ${AGGREGATES} FROM llm_usage ${where} GROUP BY ${groupBy} ORDER BY ${orderBy}`,
      params,
    );

  const [totals, byOperation, byModel, byMonth] = await Promise.all([
    pool.query<AggregateRow>(`SELECT ${AGGREGATES} FROM llm_usage ${where}`, params),
    grouped("operation", "operation", "cost_usd DESC, operation"),
    grouped("provider, model", "provider, model", "cost_usd DESC, provider, model"),
    grouped(
      "to_char(date_trunc('month', created_at), 'YYYY-MM') AS month",
      "1",
      "1",
    ),
  ]);

  return {
    totals: toAggregate(totals.rows[0]),
    byOperation: byOperation.rows.map((r) => ({ operation: r.operation, ...toAggregate(r) })),
    byModel: byModel.rows.map((r) => ({
      provider: r.provider,
      model: r.model,
      ...toAggregate(r),
    })),
    byMonth: byMonth.rows.map((r) => ({ month: r.month, ...toAggregate(r) })),
  };
}
