"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { pollRun, type RunProgress } from "@/lib/screening/pollRun";

interface RunBannerProps {
  runId: string;
  jobId: string;
}

type BannerState =
  | { kind: "watching"; progress: RunProgress | null }
  | { kind: "finished"; progress: RunProgress }
  | { kind: "error"; message: string };

/** Watches a screening run started from New screening and refreshes the shortlist when it ends. */
export function RunBanner({ runId, jobId }: RunBannerProps) {
  const router = useRouter();
  const [state, setState] = useState<BannerState>({ kind: "watching", progress: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "watching", progress: null });
    pollRun(runId, (progress) => setState({ kind: "watching", progress }), {
      signal: controller.signal,
    })
      .then((final) => {
        setState({ kind: "finished", progress: final });
        router.refresh();
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          kind: "error",
          message: err instanceof Error ? err.message : "Could not read screening progress.",
        });
      });
    return () => controller.abort();
  }, [runId, attempt, router]);

  const dismiss = () => router.replace(`/jobs/${jobId}`);

  if (state.kind === "error") {
    return (
      <Notice role="alert" className="flex flex-wrap items-center justify-between gap-3">
        <span>{state.message}</span>
        <Button onClick={() => setAttempt((n) => n + 1)}>Check again</Button>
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
        {queued ? "Screening queued. It starts when the worker picks it up." : `Screening: ${done} of ${total} resumes done`}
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
