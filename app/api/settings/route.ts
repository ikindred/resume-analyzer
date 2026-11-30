import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { withTransaction } from "@/lib/records/db";
import { settingsInputSchema } from "@/lib/schemas/settings";
import { getEffectiveSettings, saveSettings } from "@/lib/settings/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UNDEFINED_TABLE = "42P01";

/** What the app uses right now (database, then env, then built-in default). */
export async function GET() {
  try {
    return NextResponse.json({ settings: await getEffectiveSettings(getPool()) });
  } catch (err) {
    console.error("[settings][get]", err);
    return NextResponse.json({ error: "Failed to load settings." }, { status: 500 });
  }
}

/** Saves the whole settings form at once (provider and models are validated together). */
export async function PUT(request: Request) {
  const parsed = settingsInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid settings." },
      { status: 400 },
    );
  }

  try {
    const pool = getPool();
    await withTransaction(pool, (db) => saveSettings(db, parsed.data));
    return NextResponse.json({ settings: await getEffectiveSettings(pool) });
  } catch (err) {
    if ((err as { code?: string } | null)?.code === UNDEFINED_TABLE) {
      return NextResponse.json(
        { error: "Settings are not set up yet. Run `npm run migrate` (migration 007) first." },
        { status: 503 },
      );
    }
    console.error("[settings][put]", err);
    return NextResponse.json({ error: "Failed to save settings." }, { status: 500 });
  }
}
