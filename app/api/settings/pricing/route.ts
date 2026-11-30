import { NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { pricingInputSchema } from "@/lib/schemas/settings";
import {
  addPricingRow,
  configuredEmbeddingModel,
  listPricing,
  pricedModelIds,
} from "@/lib/settings/pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json({ items: await listPricing(getPool()) });
  } catch (err) {
    console.error("[settings][pricing][get]", err);
    return NextResponse.json({ error: "Failed to load pricing." }, { status: 500 });
  }
}

/** Adds a NEW dated price row. Existing rows are never edited (the ledger keeps its history). */
export async function POST(request: Request) {
  const parsed = pricingInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid price." },
      { status: 400 },
    );
  }

  try {
    const result = await addPricingRow(getPool(), parsed.data, {
      allowedModels: pricedModelIds(configuredEmbeddingModel()),
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ items: await listPricing(getPool()) }, { status: 201 });
  } catch (err) {
    console.error("[settings][pricing][post]", err);
    return NextResponse.json({ error: "Failed to save the price." }, { status: 500 });
  }
}
