import { NextResponse } from "next/server";
import { analyzeResume } from "@/lib/analyzeResume";
import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import { readResume } from "@/lib/ingest/readResume";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const entry = formData.get("file");
    const criteria = parseHrCriteriaJson(
      typeof formData.get("criteria") === "string"
        ? (formData.get("criteria") as string)
        : null,
    );

    const modelField = formData.get("model");
    const requestedModel =
      typeof modelField === "string" ? modelField : undefined;

    if (!(entry instanceof File)) {
      return NextResponse.json(
        {
          error:
            "Missing file field. Upload a PDF or Word (.docx) using the 'file' field.",
        },
        { status: 400 },
      );
    }

    const read = await readResume(entry);
    if (!read.ok) {
      return NextResponse.json({ error: read.error }, { status: read.status });
    }
    const { kind, buffer, text: resumeText, ocr } = read;

    let visionName = "";
    if (kind === "pdf" && !ocr) {
      visionName = await extractNameFromPdfVision(buffer);
    }

    const analysis = await analyzeResume(resumeText, criteria, {
      fileName: entry.name,
      model: requestedModel,
    });

    if (kind === "pdf" && visionName.trim()) {
      const visionTrimmed = visionName.trim();
      const visionTokens = visionTrimmed.split(/\s+/).filter(Boolean).length;
      const extractedName = analysis.candidateName?.trim() ?? "";
      const extractedTokens = extractedName.length
        ? extractedName.split(/\s+/).filter(Boolean).length
        : 0;
      if (visionTokens > extractedTokens) {
        analysis.candidateName = visionTrimmed;
      }
    }

    return NextResponse.json({
      analysis,
      extractedText: resumeText,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "An unexpected error occurred";

    if (
      message.includes("OPENAI_API_KEY") ||
      message.includes("not configured")
    ) {
      return NextResponse.json(
        { error: "Resume analysis is not configured on the server." },
        { status: 500 },
      );
    }

    if (
      message.includes("Analysis must") ||
      message.includes("Missing or invalid") ||
      message.includes("Invalid recommendation") ||
      message.includes("fitScore") ||
      message.includes("Model returned invalid JSON") ||
      message.includes("Empty response from model") ||
      message.includes("(extraction)") ||
      message.includes("(screening)")
    ) {
      return NextResponse.json(
        { error: "Could not parse AI response. Please try again." },
        { status: 502 },
      );
    }

    console.error("[analyze]", err);
    return NextResponse.json(
      { error: "Something went wrong while analyzing the resume." },
      { status: 500 },
    );
  }
}
