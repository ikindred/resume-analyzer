"use client";

import { useEffect, useRef, useState } from "react";
import { pollRun, type RunProgress } from "@/lib/screening/pollRun";

const DRAIN_KICK_MS = 5000;

export type RunWatchState =
  | { kind: "watching"; progress: RunProgress | null }
  | { kind: "finished"; progress: RunProgress }
  | { kind: "error"; message: string };

/**
 * Watches a screening run. There is no always-on worker: while a page uses this hook it asks the
 * server to work through the queue every few seconds (the call answers at once and does nothing
 * when nothing is waiting or enough files are already in progress), and polls the run's progress.
 */
export function useRunWatcher(runId: string, onFinished?: (progress: RunProgress) => void) {
  const [state, setState] = useState<RunWatchState>({ kind: "watching", progress: null });
  const [attempt, setAttempt] = useState(0);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  useEffect(() => {
    const controller = new AbortController();
    setState({ kind: "watching", progress: null });

    const kick = () =>
      void fetch("/api/queue/drain", { method: "POST", signal: controller.signal }).catch(() => {});
    kick();
    const timer = setInterval(kick, DRAIN_KICK_MS);

    pollRun(runId, (progress) => setState({ kind: "watching", progress }), { signal: controller.signal })
      .then((final) => {
        clearInterval(timer);
        setState({ kind: "finished", progress: final });
        finishedRef.current?.(final);
      })
      .catch((err: unknown) => {
        clearInterval(timer);
        if (controller.signal.aborted) return;
        setState({
          kind: "error",
          message: err instanceof Error ? err.message : "Could not read screening progress.",
        });
      });
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [runId, attempt]);

  return { state, retry: () => setAttempt((n) => n + 1) };
}
