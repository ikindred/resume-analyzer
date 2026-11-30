import { describe, expect, it } from "vitest";
import { isSupabaseUrl, poolConnection, SUPABASE_CA } from "@/lib/databaseSsl.mjs";

const POOLER = "postgresql://postgres.abc:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres";
const DIRECT = "postgresql://postgres:pw@db.abc.supabase.co:5432/postgres";
const NEON = "postgresql://u:pw@ep-x-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("isSupabaseUrl", () => {
  it("recognises the pooler and the direct host, and nothing else", () => {
    expect(isSupabaseUrl(POOLER)).toBe(true);
    expect(isSupabaseUrl(DIRECT)).toBe(true);
    expect(isSupabaseUrl(NEON)).toBe(false);
    expect(isSupabaseUrl("postgres://u:pw@localhost:5432/db")).toBe(false);
    // A lookalike host or a "supabase.com" inside the password must not count.
    expect(isSupabaseUrl("postgres://u:x.supabase.com@evil.example.com/db")).toBe(false);
    expect(isSupabaseUrl("postgres://u:pw@supabase.com.evil.example/db")).toBe(false);
  });

  it("survives a password with characters that break URL parsing", () => {
    expect(isSupabaseUrl("postgresql://postgres.abc:p@ss/w#rd@aws-0-x.pooler.supabase.com:5432/postgres")).toBe(true);
  });
});

describe("poolConnection", () => {
  it("verifies Supabase hosts against Supabase's CA", () => {
    const out = poolConnection(POOLER);
    expect(out.connectionString).toBe(POOLER);
    expect(out.ssl).toEqual({ ca: SUPABASE_CA, rejectUnauthorized: true });
  });

  it("drops ssl params from the URL so they cannot override the verified setting", () => {
    expect(poolConnection(`${POOLER}?sslmode=require`).connectionString).toBe(POOLER);
    expect(poolConnection(`${POOLER}?sslmode=verify-full&application_name=x`).connectionString).toBe(
      `${POOLER}?application_name=x`,
    );
    expect(poolConnection(`${DIRECT}?uselibpqcompat=true&sslmode=require`).connectionString).toBe(DIRECT);
  });

  it("leaves every other host exactly as it was", () => {
    expect(poolConnection(NEON)).toEqual({ connectionString: NEON });
  });

  it("ships a well-formed single PEM certificate", () => {
    expect(SUPABASE_CA.match(/-----BEGIN CERTIFICATE-----/g)).toHaveLength(1);
    expect(SUPABASE_CA.trim().endsWith("-----END CERTIFICATE-----")).toBe(true);
  });
});
