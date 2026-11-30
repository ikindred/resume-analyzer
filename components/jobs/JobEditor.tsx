"use client";

import { useEffect, useState } from "react";
import { RequirementsEditor } from "@/components/screening/RequirementsEditor";
import { Button, Card, Field, Input, Notice, Select, Textarea } from "@/components/ui";
import { EMPTY_HR_CRITERIA, type HrCriteria } from "@/lib/hrCriteria";
import { explodeCriteria } from "@/lib/rag/requirements";
import type { JobDetail } from "@/lib/records/jobs";
import { rowsFromDrafts, rowsToPayload, type RequirementRow } from "@/lib/screening/requirementRows";
import { errorMessage, jsonRequest, requestJson } from "@/lib/ui/http";

export type EditorTarget = { mode: "new" } | { mode: "edit"; id: string };

interface JobEditorProps {
  target: EditorTarget;
  /** Applicants of the job being edited: a changed requirement list makes their scores stale. */
  applicants: number;
  onSaved: (message: string) => void;
  onCancel: () => void;
}

type EditorStatus = "open" | "closed" | "archived";

/**
 * The Jobs editor panel: title, location, status, JD (+ extract) and the weighted requirements.
 * Saving a changed requirement list on a job with applicants bumps its requirements version.
 * Mount it with a `key` per target so its state resets.
 */
export function JobEditor({ target, applicants, onSaved, onCancel }: JobEditorProps) {
  const isEdit = target.mode === "edit";
  const [loading, setLoading] = useState(isEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [status, setStatus] = useState<EditorStatus>("open");
  const [jobDescription, setJobDescription] = useState("");
  const [criteria, setCriteria] = useState<HrCriteria>(EMPTY_HR_CRITERIA);
  const [rows, setRows] = useState<RequirementRow[]>([]);
  const [version, setVersion] = useState(1);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const jobId = target.mode === "edit" ? target.id : null;

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    requestJson<{ job: JobDetail }>(`/api/jobs/${jobId}`, { signal: controller.signal }, "Could not load the job.")
      .then(({ job }) => {
        setTitle(job.title);
        setLocation(job.location ?? "");
        setStatus(job.status);
        setJobDescription(job.jdText);
        setCriteria(job.criteria);
        setRows(rowsFromDrafts(job.requirements));
        setVersion(job.requirementsVersion);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(errorMessage(err, "Could not load the job."));
        setLoading(false);
      });
    return () => controller.abort();
  }, [jobId]);

  async function extract() {
    setExtracting(true);
    setExtractError(null);
    try {
      const extracted = await requestJson<HrCriteria>(
        "/api/extract-criteria",
        jsonRequest("POST", { jobDescription }),
        "Could not extract requirements.",
      );
      const next = { ...EMPTY_HR_CRITERIA, ...extracted };
      setCriteria(next);
      setRows(rowsFromDrafts(explodeCriteria(next)));
    } catch (err) {
      setExtractError(errorMessage(err, "Could not extract requirements."));
    } finally {
      setExtracting(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    const body = {
      title,
      jobDescription,
      location: location.trim() || null,
      criteria,
      requirements: rowsToPayload(rows),
    };
    try {
      if (jobId) {
        // An archived job stays archived unless a status is chosen (which restores it).
        const result = await requestJson<{ bumped: boolean; requirementsVersion: number }>(
          `/api/jobs/${jobId}`,
          jsonRequest("PATCH", status === "archived" ? body : { ...body, status }),
          "Could not save the job.",
        );
        onSaved(
          result.bumped && applicants > 0
            ? `Saved. Requirements are now v${result.requirementsVersion}: existing scores are stale. Re-score from the job page.`
            : "Saved.",
        );
      } else {
        await requestJson("/api/jobs", jsonRequest("POST", { ...body, status }), "Could not save the job.");
        onSaved("Job added.");
      }
    } catch (err) {
      setError(errorMessage(err, "Could not save the job."));
      setSaving(false);
    }
  }

  const blockers = [
    !title.trim() ? "Add a job title" : null,
    rows.length === 0 ? "Add at least one requirement" : null,
  ].filter((b): b is string => b !== null);

  if (loading || loadError) {
    return (
      <Card as="aside" className="p-5" aria-label="Job editor">
        {loadError ? (
          <Notice tone="danger" role="alert">
            {loadError}
          </Notice>
        ) : (
          <p className="m-0 text-sm text-muted" role="status">
            Loading job…
          </p>
        )}
      </Card>
    );
  }

  return (
    <Card as="aside" className="flex flex-col gap-3.5 p-5" aria-label="Job editor">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-base font-bold text-fg">{isEdit ? "Edit job" : "New job"}</h2>
        <span className="text-xs text-muted">Requirements v{version}</span>
      </div>

      <Field label="Job title" htmlFor="job-title">
        <Input id="job-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>

      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Location" htmlFor="job-location">
          <Input id="job-location" value={location} placeholder="Makati · Hybrid" onChange={(e) => setLocation(e.target.value)} />
        </Field>
        <Field label="Status" htmlFor="job-status">
          <Select id="job-status" value={status} onChange={(e) => setStatus(e.target.value as EditorStatus)}>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            {status === "archived" ? <option value="archived">Archived</option> : null}
          </Select>
        </Field>
      </div>

      <div>
        <Field label="Job description" htmlFor="job-description">
          <Textarea
            id="job-description"
            rows={4}
            placeholder="Paste the job description"
            value={jobDescription}
            onChange={(e) => setJobDescription(e.target.value)}
          />
        </Field>
        <div className="mt-2 flex flex-wrap items-center justify-end gap-3">
          {extractError ? (
            <span role="alert" className="text-[13px] text-danger-text">
              {extractError}
            </span>
          ) : null}
          <Button onClick={extract} disabled={extracting || !jobDescription.trim()} className="border border-accent-text text-accent-text">
            {extracting ? "Extracting…" : "Extract requirements"}
          </Button>
        </div>
      </div>

      <div className="-mx-5 border-t border-divider pt-3">
        <h3 className="m-0 px-5 pb-1 text-xs font-semibold uppercase tracking-[0.05em] text-muted">
          Requirements &amp; weights
        </h3>
        <RequirementsEditor rows={rows} onRowsChange={setRows} locked={false} />
      </div>

      {isEdit && applicants > 0 ? (
        <Notice tone="gate">
          This job has {applicants} {applicants === 1 ? "applicant" : "applicants"}. Changing requirements or weights marks their scores stale until you re-score from the job page.
        </Notice>
      ) : null}
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
      {blockers.length > 0 ? <p className="m-0 text-xs text-muted">{blockers.join(" · ")}</p> : null}

      <div className="flex justify-end gap-2">
        <Button onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save} disabled={saving || blockers.length > 0}>
          {saving ? "Saving…" : "Save job"}
        </Button>
      </div>
    </Card>
  );
}
