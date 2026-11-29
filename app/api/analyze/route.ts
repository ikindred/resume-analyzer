import { NextResponse } from "next/server";
import { llmErrorResponse } from "@/lib/api/llmErrors";
import { resolveSelection } from "@/lib/llm/selection";
import { analyzeResume, screenResume } from "@/lib/screening/analyzeResumeText";
import { extractNameFromPdfVision } from "@/lib/extractNameFromPdfVision";
import { parseHrCriteriaJson } from "@/lib/hrCriteria";
import {
  fromStoredBody,
  getRecordsPool,
  loadOrReadResume,
  persistResume,
} from "@/lib/records/ingest";
import { redactContactForClient } from "@/lib/records/mask";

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

    const providerField = formData.get("provider");
    const modelField = formData.get("model");
    const requested = {
      provider: typeof providerField === "string" ? providerField : undefined,
      model: typeof modelField === "string" ? modelField : undefined,
    };
    // Reject a bad provider/model (400) before reading or OCR-ing the file.
    resolveSelection(requested, "extract");

    // RA 10173: applicant data is stored, so the recruiter must confirm consent first.
    if (formData.get("consent") !== "true") {
      return NextResponse.json(
        { error: "Confirm that applicants agreed to data processing before uploading." },
        { status: 400 },
      );
    }

    if (!(entry instanceof File)) {
      return NextResponse.json(
        {
          error:
            "Missing file field. Upload a PDF or Word (.docx) using the 'file' field.",
        },
        { status: 400 },
      );
    }

    const pool = getRecordsPool();
    const loaded = await loadOrReadResume(entry, pool);
    if (!loaded.ok) {
      return NextResponse.json({ error: loaded.error }, { status: loaded.status });
    }
    const { kind, buffer, text: resumeText, ocr } = loaded;

    // A cached resume already has its (merged) name stored, and no bytes left to inspect.
    let visionName = "";
    if (kind === "pdf" && !ocr && buffer) {
      visionName = await extractNameFromPdfVision(buffer);
    }

    const options = { fileName: entry.name, ...requested };
    const analysis = loaded.cached
      ? await screenResume(fromStoredBody(loaded.cached), resumeText, criteria, options)
      : await analyzeResume(resumeText, criteria, options);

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

    // Persist after the name merge so the stored name matches what the recruiter sees.
    const record = await persistResume(pool, { fileName: entry.name, loaded, analysis });

    return NextResponse.json({
      analysis: redactContactForClient(analysis),
      extractedText: resumeText,
      record,
    });
  } catch (err) {
    const mapped = llmErrorResponse(
      err,
      "Resume analysis is not configured on the server.",
    );
    if (mapped) return mapped;

    console.error("[analyze]", err);
    return NextResponse.json(
      { error: "Something went wrong while analyzing the resume." },
      { status: 500 },
    );
  }
}
