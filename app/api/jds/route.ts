import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";

export const runtime = "nodejs";

/**
 * Read-only list for the legacy "Saved" page. Jobs are created and edited only through the Jobs
 * module (`POST /api/jobs`), never from here.
 */
export async function GET() {
  try {
    const pool = getPool();
    const res = await pool.query(
      "SELECT id, title, jd_text, criteria, created_at FROM job_descriptions ORDER BY created_at DESC LIMIT 50",
    );
    return NextResponse.json({ items: res.rows });
  } catch (err) {
    console.error("[jds][get]", err);
    return NextResponse.json(
      { error: "Failed to load saved job descriptions." },
      { status: 500 },
    );
  }
}
