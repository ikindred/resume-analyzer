"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useRunWatcher } from "@/components/screening/useRunWatcher";
import { Button, Card, Notice } from "@/components/ui";
import type { RunProgressFile } from "@/lib/screening/pollRun";
import { FINISHING_MESSAGE, progressMessage } from "@/lib/screening/progressMessage";
import { cx } from "@/lib/ui/cx";

interface ScreeningProgressProps {
  runId: string;
  jobId: string;
  jobTitle: string;
}

const MESSAGE_TICK_MS = 3500;
/** Long enough to read "report ready" before the results replace this screen. */
const REDIRECT_DELAY_MS = 1200;

const FILE_MARK: Record<RunProgressFile["status"], { symbol: string; label: string; className: string }> = {
  done: { symbol: "✓", label: "Screened", className: "text-ok-text" },
  failed: { symbol: "✕", label: "Failed", className: "text-danger-text" },
  queued: { symbol: "…", label: "Waiting", className: "text-muted" },
};

function Spinner() {
  return (
    <div
      aria-hidden
      className="h-14 w-14 rounded-full border-4 border-track border-t-accent motion-safe:animate-spin"
    />
  );
}

/**
 * The screen between "Run screening" and the results: it keeps the queue moving, shows real
 * progress with a changing status line, and opens the job's report when the run ends.
 */
export function ScreeningProgress({ runId, jobId, jobTitle }: ScreeningProgressProps) {
  const router = useRouter();
  const { state, retry } = useRunWatcher(runId);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), MESSAGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const finishedOk = state.kind === "finished" && state.progress.status === "done";
  useEffect(() => {
    if (!finishedOk) return;
    const timer = setTimeout(() => router.replace(`/jobs/${jobId}`), REDIRECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [finishedOk, router, jobId]);

  if (state.kind === "error") {
    return (
      <Card className="mx-auto max-w-xl p-6">
        <Notice role="alert" className="flex flex-wrap items-center justify-between gap-3">
          <span>{state.message}</span>
          <Button onClick={retry}>Check again</Button>
        </Notice>
        <p className="mt-3 text-sm text-muted">
          The screening keeps its place. Check again, or open the job to see where it stands.
        </p>
        <Button href={`/jobs/${jobId}`} className="mt-3">
          Open {jobTitle}
        </Button>
      </Card>
    );
  }

  if (state.kind === "finished" && state.progress.status === "failed") {
    return (
      <Card className="mx-auto max-w-xl p-6">
        <Notice tone="danger" role="alert">
          Screening failed: {state.progress.error ?? "every file failed."}
        </Notice>
        <div className="mt-4 flex flex-wrap gap-2.5">
          <Button href={`/screen?jobId=${jobId}`} variant="primary">
            Try again
          </Button>
          <Button href={`/jobs/${jobId}`}>Open {jobTitle}</Button>
        </div>
      </Card>
    );
  }

  const progress = state.progress;
  const done = progress ? progress.completed + progress.failed : 0;
  const total = progress?.total ?? 0;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const message = finishedOk ? FINISHING_MESSAGE : progressMessage(progress, tick);

  return (
    <Card className="mx-auto flex max-w-xl flex-col items-center gap-5 px-6 py-10 text-center">
      {finishedOk ? (
        <div aria-hidden className="flex h-14 w-14 items-center justify-center rounded-full bg-accent text-2xl text-primary-fg">
          ✓
        </div>
      ) : (
        <Spinner />
      )}

      <div>
        <p className="m-0 text-xs font-bold uppercase tracking-[0.05em] text-muted">Screening for {jobTitle}</p>
        <h1 role="status" aria-live="polite" className="m-0 mt-1.5 font-display text-[24px] font-bold text-fg">
          {message}
        </h1>
        <p className="mt-1.5 text-sm text-muted">
          {total > 0 ? `${done} of ${total} resumes done` : "Starting up"} · keep this page open
        </p>
      </div>

      <div
        role="progressbar"
        aria-label="Screening progress"
        aria-valuemin={0}
        aria-valuemax={Math.max(total, 1)}
        aria-valuenow={done}
        className="h-2 w-full rounded-full bg-track"
      >
        <div
          className={cx("h-2 rounded-full bg-accent transition-[width] duration-500", total === 0 && "w-0")}
          style={total > 0 ? { width: `${Math.max(percent, 4)}%` } : undefined}
        />
      </div>

      {progress && progress.files.length > 0 ? (
        <ul className="m-0 w-full list-none divide-y divide-divider p-0 text-left text-sm">
          {progress.files.map((file) => {
            const mark = FILE_MARK[file.status];
            return (
              <li key={file.fileName} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 truncate text-fg">{file.fileName}</span>
                <span className={cx("shrink-0 text-xs font-semibold", mark.className)}>
                  <span aria-hidden>{mark.symbol}</span> {mark.label}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Card>
  );
}
