"use client";

import { useEffect, useState } from "react";
import { Button, Notice, Select } from "@/components/ui";
import type { DeletePreview } from "@/lib/records/deletion";
import { errorMessage, requestJson } from "@/lib/ui/http";

export type DeletedEvent = { kind: "candidate" } | { kind: "resume"; resumeId: string };

interface DeleteCandidateDialogProps {
  candidateId: string;
  /** Pre-selects this resume in "Delete this resume only" (the one the current page shows). */
  resumeId?: string | null;
  onClose: () => void;
  onDeleted: (event: DeletedEvent) => void;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * "Delete…" for a candidate (talent pool card, candidate page). Loads what would go, then offers
 * the two deletes: this resume only (a wrong CV; the person stays) or the candidate completely.
 */
export function DeleteCandidateDialog({ candidateId, resumeId, onClose, onDeleted }: DeleteCandidateDialogProps) {
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState<"resume" | "candidate" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    requestJson<{ preview: DeletePreview }>(
      `/api/candidates/${candidateId}/delete-preview`,
      { signal: controller.signal },
      "Could not load what would be deleted.",
    )
      .then(({ preview: loaded }) => {
        setPreview(loaded);
        const preferred = loaded.resumes.find((r) => r.id === resumeId) ?? loaded.resumes[loaded.resumes.length - 1];
        setSelected(preferred?.id ?? "");
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(err, "Could not load what would be deleted."));
      });
    return () => controller.abort();
  }, [candidateId, resumeId]);

  async function remove(kind: "resume" | "candidate") {
    setBusy(kind);
    setError(null);
    try {
      const url = kind === "candidate" ? `/api/candidates/${candidateId}` : `/api/resumes/${selected}`;
      await requestJson(url, { method: "DELETE" }, "Could not delete.");
      onDeleted(kind === "candidate" ? { kind } : { kind, resumeId: selected });
    } catch (err) {
      setError(errorMessage(err, "Could not delete."));
      setBusy(null);
    }
  }

  const name = preview?.name || "this candidate";

  return (
    <section role="alertdialog" aria-label="Delete record" className="rounded-card border-2 border-danger-text/40 bg-surface p-5 text-left">
      {loadError ? (
        <Notice tone="danger" role="alert">
          {loadError}
        </Notice>
      ) : !preview ? (
        <p className="m-0 text-sm text-muted" role="status">
          Loading…
        </p>
      ) : (
        <>
          <div className="text-base font-bold text-fg">Delete {name}?</div>
          <p className="mt-1.5 text-sm text-body">
            {plural(preview.resumes.length, "resume")} on file · {plural(preview.applications, "application")}
            {preview.jobs.length > 0 ? ` (${preview.jobs.join(", ")})` : ""}
          </p>

          <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-line p-3.5">
              <div className="text-sm font-bold text-fg">Delete this resume only</div>
              <p className="mt-1 text-[13px] leading-normal text-muted">
                For a wrong CV upload. Removes the file, its chunks and its scores. The candidate record stays so you can upload the right file.
              </p>
              {preview.resumes.length > 1 ? (
                <Select
                  id="delete-resume"
                  aria-label="Resume to delete"
                  value={selected}
                  onChange={(e) => setSelected(e.target.value)}
                  className="mt-2 text-[13px]"
                >
                  {preview.resumes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.fileName} · {new Date(r.uploadedAt).toLocaleDateString()}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Button
                variant="danger"
                className="mt-3 text-[13px]"
                disabled={busy !== null || !selected}
                onClick={() => remove("resume")}
              >
                {busy === "resume" ? "Deleting…" : "Delete resume"}
              </Button>
            </div>

            <div className="rounded-xl border border-danger-text/40 bg-danger-soft p-3.5">
              <div className="text-sm font-bold text-fg">Delete candidate completely</div>
              <p className="mt-1 text-[13px] leading-normal text-muted">
                Removes the person, all resumes, applications, scores and interview questions. Billing history is kept without their details. Can&apos;t be undone.
              </p>
              <Button
                variant="primary"
                className="mt-3 bg-danger-text text-[13px] text-white"
                disabled={busy !== null}
                onClick={() => remove("candidate")}
              >
                {busy === "candidate" ? "Deleting…" : "Delete candidate"}
              </Button>
            </div>
          </div>

          {error ? (
            <Notice tone="danger" role="alert" className="mt-3">
              {error}
            </Notice>
          ) : null}
        </>
      )}
      <div className="mt-3 flex justify-end">
        <Button onClick={onClose} disabled={busy !== null}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
