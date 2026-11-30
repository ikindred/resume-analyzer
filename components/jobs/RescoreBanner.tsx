"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { errorMessage, requestJson } from "@/lib/ui/http";

interface RescoreBannerProps {
  jobId: string;
  staleCount: number;
  requirementsVersion: number;
}

/**
 * "N scores are stale. Re-score": the requirements changed after these applications were scored.
 * Re-scoring judges them again against the current requirements (no re-upload, no new embeddings)
 * and the run shows up in the usual progress banner.
 */
export function RescoreBanner({ jobId, staleCount, requirementsVersion }: RescoreBannerProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rescore() {
    setBusy(true);
    setError(null);
    try {
      const run = await requestJson<{ runId: string }>(
        `/api/jobs/${jobId}/rescore`,
        { method: "POST" },
        "Could not start the re-score.",
      );
      router.push(`/jobs/${jobId}?runId=${run.runId}`);
    } catch (err) {
      setError(errorMessage(err, "Could not start the re-score."));
      setBusy(false);
    }
  }

  return (
    <Notice tone="gate" role="status" className="flex flex-wrap items-center justify-between gap-3">
      <span>
        <b>
          {staleCount} {staleCount === 1 ? "score is" : "scores are"} stale.
        </b>{" "}
        The requirements changed (now v{requirementsVersion}) after {staleCount === 1 ? "this candidate was" : "these candidates were"} scored.
        {error ? <span role="alert" className="mt-1 block text-danger-text">{error}</span> : null}
      </span>
      <Button variant="primary" onClick={rescore} disabled={busy}>
        {busy ? "Starting…" : "Re-score"}
      </Button>
    </Notice>
  );
}
