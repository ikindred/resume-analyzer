/**
 * Multipart body of POST /api/runs and of the /api/rank + /api/analyze shims (same fields, so the
 * three routes share one handler). Pure: no I/O.
 */
import type { SelectionInput } from "@/lib/llm/selection";

export type RunForm =
  | {
      ok: true;
      files: File[];
      /** `provider` plus `model` = the judge model. */
      selection: SelectionInput;
      /** Extraction model; the provider's default extract model when omitted. */
      extractModel?: string;
      /** An existing open job (Screen resumes never creates jobs). */
      jobId: string;
      /** Also screen the top 20 talent pool matches for the job (PLAN Phase 6). */
      includePool: boolean;
    }
  | { ok: false; status: 400; error: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID_RE.test(value.trim());

const text = (formData: FormData, key: string): string | undefined => {
  const value = formData.get(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

export function readRunForm(formData: FormData): RunForm {
  // RA 10173: applicant data is stored, so the recruiter must confirm consent first.
  if (formData.get("consent") !== "true") {
    return {
      ok: false,
      status: 400,
      error: "Confirm that applicants agreed to data processing before uploading.",
    };
  }

  const jobId = text(formData, "jobId");
  if (jobId === undefined) {
    return { ok: false, status: 400, error: "Pick a job to screen against. Add one in Jobs first." };
  }
  if (!isUuid(jobId)) {
    return { ok: false, status: 400, error: "jobId must be a valid id." };
  }

  const files = [...formData.getAll("files"), ...formData.getAll("file")].filter(
    (f): f is File => f instanceof File,
  );

  return {
    ok: true,
    files,
    selection: { provider: text(formData, "provider"), model: text(formData, "model") },
    extractModel: text(formData, "extractModel"),
    jobId,
    includePool: text(formData, "includePool") === "true",
  };
}
