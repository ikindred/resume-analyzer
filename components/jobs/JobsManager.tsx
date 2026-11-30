"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { JobEditor, type EditorTarget } from "@/components/jobs/JobEditor";
import { Button, Card, Chip, Notice } from "@/components/ui";
import { relativeTime } from "@/lib/format";
import { errorMessage, requestJson } from "@/lib/ui/http";
import { cx } from "@/lib/ui/cx";
import { kindLabel } from "@/lib/ui/tones";

export type JobTab = "open" | "closed" | "archived";

/** One Jobs-table row; dates are ISO strings so it can cross the server/client boundary. */
export interface JobRowData {
  id: string;
  title: string;
  status: JobTab;
  location: string | null;
  updatedAt: string;
  requirementsVersion: number;
  requirementCount: number;
  kindCounts: Record<string, number>;
  applicants: number;
  stale: number;
}

interface JobsManagerProps {
  jobs: JobRowData[];
  /** `/jobs?edit=<id>` opens the editor on that job. */
  initialEditId: string | null;
}

const TABS: ReadonlyArray<{ id: JobTab; label: string }> = [
  { id: "open", label: "Open" },
  { id: "closed", label: "Closed" },
  { id: "archived", label: "Archived" },
];

const KIND_ORDER = ["must", "yoe", "nice", "soft", "achievement", "school"] as const;

/** "4 must · 3 nice · 1 soft". */
const requirementSummary = (job: JobRowData): string => {
  const parts = KIND_ORDER.filter((kind) => (job.kindCounts[kind] ?? 0) > 0).map(
    (kind) => `${job.kindCounts[kind]} ${kindLabel(kind).toLowerCase()}`,
  );
  return parts.length > 0 ? parts.join(" · ") : "No requirements";
};

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

const TAB_BUTTON = "inline-flex min-h-11 items-center rounded-lg border px-3 text-[13px] transition";

function StatusChip({ status }: { status: JobTab }) {
  const tone = status === "open" ? "ok" : status === "archived" ? "gate" : "neutral";
  return (
    <Chip tone={tone} className="px-2.5 py-1 text-xs font-semibold">
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </Chip>
  );
}

/** What deleting does depends on applicants: archive keeps the shortlist, delete removes the job. */
const confirmCopy = (job: JobRowData): { message: string; cta: string } =>
  job.applicants > 0
    ? {
        message: `It has ${plural(job.applicants, "applicant")}, so it will be archived: hidden from Jobs and the screening picker, but its shortlist and scores are kept.`,
        cta: "Archive job",
      }
    : {
        message: "No applicants yet. The job and its requirements will be permanently deleted.",
        cta: "Delete permanently",
      };

export function JobsManager({ jobs, initialEditId }: JobsManagerProps) {
  const router = useRouter();
  const [tab, setTab] = useState<JobTab>("open");
  const [editor, setEditor] = useState<EditorTarget | null>(
    initialEditId ? { mode: "edit", id: initialEditId } : null,
  );
  const [confirming, setConfirming] = useState<JobRowData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const counts: Record<JobTab, number> = {
    open: jobs.filter((j) => j.status === "open").length,
    closed: jobs.filter((j) => j.status === "closed").length,
    archived: jobs.filter((j) => j.status === "archived").length,
  };
  const visible = jobs.filter((j) => j.status === tab);
  const editing = editor?.mode === "edit" ? jobs.find((j) => j.id === editor.id) : undefined;

  function startEdit(job: JobRowData) {
    setMessage(null);
    setConfirming(null);
    setEditor({ mode: "edit", id: job.id });
  }

  async function remove(job: JobRowData) {
    setBusy(true);
    setError(null);
    try {
      const result = await requestJson<{ action: "archived" | "deleted" }>(
        `/api/jobs/${job.id}`,
        { method: "DELETE" },
        "Could not delete the job.",
      );
      setMessage(result.action === "archived" ? `"${job.title}" was archived.` : `"${job.title}" was deleted.`);
      setConfirming(null);
      if (editor?.mode === "edit" && editor.id === job.id) setEditor(null);
      router.refresh();
    } catch (err) {
      setError(errorMessage(err, "Could not delete the job."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-[22px]">
      <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-[18px]">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="m-0 font-display text-[28px] font-bold text-fg">Jobs</h1>
            <p className="mt-1 text-sm text-muted">
              Create and maintain jobs here. Resumes are screened against them in Screen resumes.
            </p>
          </div>
          <Button
            variant="primary"
            onClick={() => {
              setMessage(null);
              setConfirming(null);
              setEditor({ mode: "new" });
            }}
          >
            + Add job
          </Button>
        </header>

        {message ? (
          <Notice tone="ok" role="status">
            {message}
          </Notice>
        ) : null}

        <div role="group" aria-label="Job status" className="flex flex-wrap gap-1.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cx(
                TAB_BUTTON,
                tab === t.id
                  ? "border-primary bg-primary font-semibold text-primary-fg"
                  : "border-line-strong bg-surface font-medium text-fg hover:bg-subtle",
              )}
            >
              {t.label} ({counts[t.id]})
            </button>
          ))}
        </div>

        <Card className="overflow-hidden">
          {visible.length === 0 ? (
            <p className="px-5 py-8 text-sm text-muted">
              {tab === "open" ? "No open jobs. Add one to start screening resumes." : `No ${tab} jobs.`}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-sm">
                <caption className="sr-only">Jobs, most recently updated first</caption>
                <thead>
                  <tr className="text-left text-xs uppercase tracking-[0.05em] text-muted">
                    <th scope="col" className="px-5 py-3 font-semibold">Job</th>
                    <th scope="col" className="px-2 py-3 font-semibold">Requirements</th>
                    <th scope="col" className="px-2 py-3 font-semibold">Applicants</th>
                    <th scope="col" className="px-2 py-3 font-semibold">Status</th>
                    <th scope="col" className="px-5 py-3 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((job) => (
                    <tr
                      key={job.id}
                      className={cx("border-t border-divider", editing?.id === job.id && "bg-accent-soft/50")}
                    >
                      <td className="px-5 py-3.5">
                        <Link
                          href={`/jobs/${job.id}`}
                          className="inline-flex min-h-11 items-center font-semibold text-fg hover:text-accent-text hover:underline"
                        >
                          {job.title}
                        </Link>
                        <div className="text-xs text-muted">
                          {[job.location, `updated ${relativeTime(job.updatedAt)}`].filter(Boolean).join(" · ")}
                        </div>
                      </td>
                      <td className="px-2 py-3.5 text-[13px] text-body">
                        {requirementSummary(job)}
                        <div className="text-xs text-muted">v{job.requirementsVersion}</div>
                      </td>
                      <td className="px-2 py-3.5 font-display font-bold">
                        {job.applicants}
                        {job.stale > 0 ? (
                          <Chip tone="gate" className="ml-2 px-2 py-0.5 text-[11px] font-bold">
                            {job.stale} stale
                          </Chip>
                        ) : null}
                      </td>
                      <td className="px-2 py-3.5"><StatusChip status={job.status} /></td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-right">
                        <Button className="min-h-11 px-3 text-[13px]" onClick={() => startEdit(job)}>
                          Edit
                        </Button>
                        {job.status === "archived" && job.applicants > 0 ? null : (
                          <Button
                            variant="danger"
                            className="ml-1.5 min-h-11 px-3 text-[13px]"
                            aria-label={`Delete ${job.title}`}
                            onClick={() => {
                              setMessage(null);
                              setError(null);
                              setConfirming(job);
                            }}
                          >
                            Delete
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {confirming ? (
          <section
            role="alertdialog"
            aria-label="Delete job"
            className="rounded-card border-2 border-danger-text/40 bg-surface px-5 py-[18px]"
          >
            <div className="text-[15px] font-bold text-fg">Delete “{confirming.title}”?</div>
            <p className="mt-1.5 text-sm leading-normal text-body">{confirmCopy(confirming).message}</p>
            {error ? (
              <Notice tone="danger" role="alert" className="mt-3">
                {error}
              </Notice>
            ) : null}
            <div className="mt-3.5 flex justify-end gap-2">
              <Button onClick={() => setConfirming(null)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => remove(confirming)} disabled={busy}>
                {busy ? "Working…" : confirmCopy(confirming).cta}
              </Button>
            </div>
          </section>
        ) : null}
      </div>

      <div className="min-w-0 flex-[2_1_380px]">
        {editor ? (
          <JobEditor
            key={editor.mode === "edit" ? editor.id : "new"}
            target={editor}
            applicants={editing?.applicants ?? 0}
            onSaved={(text) => {
              setMessage(text);
              setEditor(null);
              router.refresh();
            }}
            onCancel={() => setEditor(null)}
          />
        ) : (
          <Card as="aside" className="p-5" aria-label="Job editor">
            <p className="m-0 text-sm text-muted">Pick a job to edit, or add a new one.</p>
          </Card>
        )}
      </div>
    </div>
  );
}
