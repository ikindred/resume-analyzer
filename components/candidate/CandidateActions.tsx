"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { ResumeAnalysis } from "@/lib/analyzeResume";
import { DeleteCandidateDialog } from "@/components/candidate/DeleteCandidateDialog";
import { Button, Notice } from "@/components/ui";
import type { HrCriteria } from "@/lib/hrCriteria";
import { cx } from "@/lib/ui/cx";
import { pipelineActions } from "@/lib/ui/pipeline";

interface CandidateActionsProps {
  applicationId: string;
  candidateId: string;
  /** The resume this application was scored from (pre-selected in the delete dialog). */
  resumeId: string | null;
  jobId: string;
  status: string;
  rating: number | null;
  /** The v2 result adapted for the PDF writers (criterion scores with their cited text). */
  analysis: ResumeAnalysis;
  criteria: HrCriteria;
}

const STARS = [1, 2, 3, 4, 5] as const;

interface PatchBody {
  status?: string;
  recruiterRating?: number | null;
}

export function CandidateActions({
  applicationId,
  candidateId,
  resumeId,
  jobId,
  status,
  rating,
  analysis,
  criteria,
}: CandidateActionsProps) {
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [isRefreshing, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localRating, setLocalRating] = useState<number | null>(rating);
  const disabled = busy !== null || isRefreshing;

  async function save(body: PatchBody, key: string): Promise<boolean> {
    setError(null);
    setBusy(key);
    try {
      const res = await fetch(`/api/applications/${applicationId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: unknown };
        throw new Error(typeof data.error === "string" ? data.error : "Could not save the change.");
      }
      startTransition(() => router.refresh());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the change.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function rate(value: number) {
    const next = localRating === value ? null : value;
    const previous = localRating;
    setLocalRating(next);
    if (!(await save({ recruiterRating: next }, "rating"))) setLocalRating(previous);
  }

  async function pdf(kind: "report" | "resume") {
    setError(null);
    setBusy(kind);
    try {
      const writer = await import("@/lib/pdfReport");
      if (kind === "report") await writer.downloadSingleResumePdf(criteria, analysis);
      else await writer.downloadFormattedResumePdf(analysis);
    } catch {
      setError("Could not create the PDF.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-2.5 md:items-end">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => pdf("resume")} disabled={disabled}>
          Resume PDF
        </Button>
        <Button onClick={() => pdf("report")} disabled={disabled}>
          Download report
        </Button>
        {pipelineActions(status).map((action) => (
          <Button
            key={action.next}
            variant={action.danger ? "danger" : "primary"}
            disabled={disabled}
            onClick={() => save({ status: action.next }, action.next)}
          >
            {action.label}
          </Button>
        ))}
        <Button variant="danger" disabled={disabled} onClick={() => setDeleting(true)}>
          Delete…
        </Button>
      </div>

      {deleting ? (
        <div className="w-full md:min-w-[520px]">
          <DeleteCandidateDialog
            candidateId={candidateId}
            resumeId={resumeId}
            onClose={() => setDeleting(false)}
            onDeleted={(event) => {
              if (event.kind === "candidate") router.push("/talent-pool");
              // This page shows the application scored from that resume, so it is gone too.
              else if (event.resumeId === resumeId) router.push(`/jobs/${jobId}`);
              else {
                setDeleting(false);
                startTransition(() => router.refresh());
              }
            }}
          />
        </div>
      ) : null}

      <div role="group" aria-label="Recruiter rating" className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
        Recruiter rating
        {STARS.map((n) => {
          const selected = localRating !== null && n <= localRating;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={localRating === n}
              aria-label={`Rate ${n} of 5`}
              disabled={disabled}
              onClick={() => rate(n)}
              className={cx(
                "h-11 w-11 rounded-lg border text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-60",
                selected
                  ? "border-primary bg-primary text-primary-fg"
                  : "border-line-strong bg-surface text-muted hover:bg-subtle",
              )}
            >
              {n}
            </button>
          );
        })}
      </div>

      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
    </div>
  );
}
