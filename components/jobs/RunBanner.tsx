"use client";

import { useRouter } from "next/navigation";
import { useRunWatcher } from "@/components/screening/useRunWatcher";
import { Button, Notice } from "@/components/ui";

interface RunBannerProps {
  runId: string;
  jobId: string;
}

/**
 * Picks up a screening run that is still going when the job page opens (the progress screen was
 * closed) and refreshes the report when it ends.
 */
export function RunBanner({ runId, jobId }: RunBannerProps) {
  const router = useRouter();
  const { state, retry } = useRunWatcher(runId, () => router.refresh());

  const dismiss = () => router.replace(`/jobs/${jobId}`);

  if (state.kind === "error") {
    return (
      <Notice role="alert" className="flex flex-wrap items-center justify-between gap-3">
        <span>{state.message}</span>
        <Button onClick={retry}>Check again</Button>
      </Notice>
    );
  }

  if (state.kind === "finished") {
    const { status, completed, failed, error } = state.progress;
    const failedRun = status === "failed";
    return (
      <Notice
        tone={failedRun ? "danger" : "ok"}
        role={failedRun ? "alert" : "status"}
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <span>
          {failedRun
            ? `Screening failed: ${error ?? "every file failed."}`
            : `Screening finished: ${completed} screened${failed > 0 ? `, ${failed} failed` : ""}.`}
        </span>
        <Button onClick={dismiss}>Dismiss</Button>
      </Notice>
    );
  }

  const progress = state.progress;
  const done = progress ? progress.completed + progress.failed : 0;
  const total = progress?.total ?? 0;
  const queued = !progress || progress.status === "queued";
  return (
    <Notice tone="info" role="status">
      <div className="font-semibold">
        {queued ? "Screening queued. It starts in a few seconds." : `Screening: ${done} of ${total} resumes done`}
      </div>
      {total > 0 ? (
        <div
          role="progressbar"
          aria-label="Screening progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          className="mt-2 h-2 w-full rounded-full bg-track"
        >
          <div className="h-2 rounded-full bg-accent" style={{ width: `${Math.round((done / total) * 100)}%` }} />
        </div>
      ) : null}
    </Notice>
  );
}
