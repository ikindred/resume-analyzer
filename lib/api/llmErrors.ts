import { NextResponse } from "next/server";
import {
  LlmConfigError,
  LlmSelectionError,
  StructuredOutputError,
} from "@/lib/llm/errors";

/**
 * Maps typed LLM-layer errors to HTTP responses. Returns null for anything else so
 * the caller can fall through to its own generic 500.
 */
export function llmErrorResponse(
  err: unknown,
  notConfiguredMessage: string,
): NextResponse | null {
  if (err instanceof LlmSelectionError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err instanceof LlmConfigError) {
    console.error("[llm] configuration error:", err.message);
    return NextResponse.json({ error: notConfiguredMessage }, { status: 500 });
  }
  if (err instanceof StructuredOutputError) {
    console.error("[llm] structured output failed:", err.message);
    return NextResponse.json(
      { error: "Could not parse AI response. Please try again." },
      { status: 502 },
    );
  }
  return null;
}
