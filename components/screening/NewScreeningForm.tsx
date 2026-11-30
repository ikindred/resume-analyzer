"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ModelPicker } from "@/components/screening/ModelPicker";
import { RequirementsEditor } from "@/components/screening/RequirementsEditor";
import { ResumeDropzone } from "@/components/screening/ResumeDropzone";
import { Button, Card, Field, Input, Notice, Textarea } from "@/components/ui";
import { EMPTY_HR_CRITERIA, type HrCriteria } from "@/lib/hrCriteria";
import type { ProviderId } from "@/lib/llm/providers";
import { explodeCriteria } from "@/lib/rag/requirements";
import { estimateJudgeCalls } from "@/lib/screening/estimate";
import { rowsFromDrafts, rowsToPayload, type RequirementRow } from "@/lib/screening/requirementRows";
import { MAX_POOL_ADD } from "@/lib/schemas/talent";
import type { UploadLimits } from "@/lib/screening/uploadFiles";
import { errorMessage, jsonRequest, requestJson } from "@/lib/ui/http";

export interface NewScreeningFormProps {
  /** `existing` screens more resumes against a saved job: its criteria are locked. */
  mode: "new" | "existing";
  jobId: string | null;
  initialTitle: string;
  initialJobDescription: string;
  initialCriteria: HrCriteria;
  initialRows: RequirementRow[];
  defaultProvider: ProviderId;
  judgeModels: Record<ProviderId, string>;
  extractModels: Record<ProviderId, string>;
  embeddingLabel: string;
  limits: UploadLimits & { concurrency: number };
  notice?: string;
}

function SectionTitle({ n, children }: { n: number; children: string }) {
  return (
    <h2 className="m-0 text-[15px] font-bold text-fg">
      <span className="text-accent-text">{n}</span> · {children}
    </h2>
  );
}

export function NewScreeningForm(props: NewScreeningFormProps) {
  const { mode, limits } = props;
  const router = useRouter();

  const [title, setTitle] = useState(props.initialTitle);
  const [jobDescription, setJobDescription] = useState(props.initialJobDescription);
  const [criteria, setCriteria] = useState<HrCriteria>(props.initialCriteria);
  const [rows, setRows] = useState<RequirementRow[]>(props.initialRows);
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [includePool, setIncludePool] = useState(false);
  const [provider, setProvider] = useState<ProviderId>(props.defaultProvider);
  const [judgeModel, setJudgeModel] = useState(props.judgeModels[props.defaultProvider]);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set once the job row exists, so a retry after a failed upload never creates a duplicate job.
  const [createdJobId, setCreatedJobId] = useState<string | null>(null);

  const existingJobId = props.jobId ?? createdJobId;
  const locked = mode === "existing" || createdJobId !== null;

  const blockers = [
    mode === "new" && !title.trim() ? "Add a job title" : null,
    rows.length === 0 ? "Add at least one requirement" : null,
    files.length === 0 ? "Add at least one resume" : null,
    !consent ? "Confirm that applicants agreed to data processing" : null,
  ].filter((b): b is string => b !== null);
  // With pool matches the count is an upper bound: fewer than 20 past applicants may qualify.
  const calls = estimateJudgeCalls(files.length + (includePool ? MAX_POOL_ADD : 0), rows);

  function chooseProvider(next: ProviderId) {
    setProvider(next);
    setJudgeModel(props.judgeModels[next]);
  }

  async function extract() {
    setExtracting(true);
    setExtractError(null);
    try {
      const extracted = await requestJson<HrCriteria>(
        "/api/extract-criteria",
        jsonRequest("POST", { jobDescription, provider, model: props.extractModels[provider] }),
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

  async function run() {
    setBusy(true);
    setError(null);
    try {
      let jobId = existingJobId;
      if (!jobId) {
        const created = await requestJson<{ jobId: string }>(
          "/api/jobs",
          jsonRequest("POST", { title, jobDescription, criteria, requirements: rowsToPayload(rows) }),
          "Could not save the job.",
        );
        jobId = created.jobId;
        setCreatedJobId(jobId);
      }

      const form = new FormData();
      files.forEach((file) => form.append("files", file));
      form.append("consent", "true");
      form.append("jobId", jobId);
      if (includePool) form.append("includePool", "true");
      form.append("provider", provider);
      form.append("model", judgeModel);
      form.append("extractModel", props.extractModels[provider]);

      const started = await requestJson<{ runId: string; jobId: string }>(
        "/api/runs",
        { method: "POST", body: form },
        "Could not start the screening.",
      );
      router.push(`/jobs/${started.jobId}?runId=${started.runId}`);
    } catch (err) {
      setError(errorMessage(err, "Could not start the screening."));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-[22px]">
      <div className="flex min-w-0 flex-[3_1_560px] flex-col gap-5">
        <header>
          <h1 className="m-0 font-display text-[28px] font-bold text-fg">New screening</h1>
          <p className="mt-1 text-sm text-muted">Job, requirements, resumes, model. Then run.</p>
        </header>

        {props.notice ? <Notice tone="info">{props.notice}</Notice> : null}
        {createdJobId && mode === "new" ? (
          <Notice tone="info" role="status">
            The job is saved. Its criteria are locked now; fix the problem below and run again.
          </Notice>
        ) : null}

        <Card className="p-5">
          <SectionTitle n={1}>Job</SectionTitle>
          <div className="mt-3.5 flex flex-col gap-3.5">
            <Field label="Job title" htmlFor="job-title">
              <Input
                id="job-title"
                value={title}
                required={mode === "new"}
                disabled={locked}
                onChange={(e) => setTitle(e.target.value)}
              />
            </Field>
            {mode === "new" && !createdJobId ? (
              <>
                <Field label="Job description" htmlFor="job-description">
                  <Textarea
                    id="job-description"
                    rows={4}
                    placeholder="Paste the job description"
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                  />
                </Field>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  {extractError ? <span role="alert" className="text-[13px] text-danger-text">{extractError}</span> : null}
                  <Button onClick={extract} disabled={extracting || !jobDescription.trim()} className="border border-accent-text text-accent-text">
                    {extracting ? "Extracting…" : "Extract requirements"}
                  </Button>
                </div>
              </>
            ) : props.initialJobDescription ? (
              <details className="text-sm text-body">
                <summary className="min-h-11 cursor-pointer py-2.5 font-semibold text-accent-text">Job description</summary>
                <p className="mt-1 whitespace-pre-line">{props.initialJobDescription}</p>
              </details>
            ) : null}
          </div>
        </Card>

        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <SectionTitle n={2}>Requirements</SectionTitle>
            {locked ? <span className="text-xs text-muted">Locked: this job already has a screening.</span> : null}
          </div>
          <RequirementsEditor rows={rows} onRowsChange={setRows} locked={locked} />
        </Card>

        <Card className="p-5">
          <SectionTitle n={3}>Resumes</SectionTitle>
          <div className="mt-3.5">
            <ResumeDropzone files={files} onFilesChange={setFiles} limits={limits} disabled={busy} />
          </div>
          <label className="mt-3.5 flex min-h-11 items-center gap-2.5 text-sm text-fg">
            <input
              type="checkbox"
              checked={includePool}
              onChange={(e) => setIncludePool(e.target.checked)}
              disabled={busy}
              className="h-6 w-6 accent-accent-text"
            />
            <span>
              Also screen the top {MAX_POOL_ADD} talent pool matches{" "}
              <span className="text-xs text-muted">(past applicants whose resumes cover the must-haves; no re-upload)</span>
            </span>
          </label>
          <label className="mt-1 flex min-h-11 items-center gap-2.5 text-sm text-fg">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="h-6 w-6 accent-accent-text"
            />
            Applicants agreed to data processing (Data Privacy Act)
          </label>
        </Card>
      </div>

      <aside className="flex min-w-0 flex-[2_1_360px] flex-col gap-5">
        <Card className="p-5">
          <h2 className="m-0 mb-3.5 text-[15px] font-bold text-fg">
            <span className="text-accent-text">4</span> · AI model
          </h2>
          <ModelPicker
            provider={provider}
            judgeModel={judgeModel}
            extractModels={props.extractModels}
            embeddingLabel={props.embeddingLabel}
            onProviderChange={chooseProvider}
            onJudgeModelChange={setJudgeModel}
          />
        </Card>

        <section className="rounded-card bg-ink p-5 text-white" aria-labelledby="run-summary">
          <div className="text-[13px] text-slate-400">{blockers.length === 0 ? "Ready to run" : "Not ready yet"}</div>
          <h2 id="run-summary" className="m-0 mt-1 font-display text-[22px] font-bold">
            {files.length} {files.length === 1 ? "resume" : "resumes"} · {rows.length} {rows.length === 1 ? "requirement" : "requirements"}
          </h2>
          <div className="mt-1 text-[13px] text-slate-300">
            {includePool ? "Up to" : "About"} {calls} judge calls, {limits.concurrency} at a time
          </div>
          {blockers.length > 0 ? (
            <ul className="m-0 mt-3 list-disc pl-5 text-[13px] text-slate-300">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
          {error ? (
            <Notice tone="danger" role="alert" className="mt-3">
              {error}
            </Notice>
          ) : null}
          <Button
            variant="accent"
            onClick={run}
            disabled={busy || blockers.length > 0}
            className="mt-4 min-h-12 w-full text-[15px]"
          >
            {busy ? "Starting…" : "Run screening"}
          </Button>
        </section>
      </aside>
    </div>
  );
}
