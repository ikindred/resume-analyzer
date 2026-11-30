"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { RequirementChips } from "@/components/jobs/RequirementChips";
import { ModelPicker } from "@/components/screening/ModelPicker";
import { ResumeDropzone } from "@/components/screening/ResumeDropzone";
import { Button, Card, Field, Notice, Select } from "@/components/ui";
import type { ProviderId } from "@/lib/llm/providers";
import type { ScreenJob } from "@/lib/records/jobs";
import { estimateJudgeCalls } from "@/lib/screening/estimate";
import { MAX_POOL_ADD } from "@/lib/schemas/talent";
import type { UploadLimits } from "@/lib/screening/uploadFiles";
import { errorMessage, requestJson } from "@/lib/ui/http";

export interface ScreenResumesFormProps {
  /** Open jobs with their current requirements; this screen never creates or edits a job. */
  jobs: ScreenJob[];
  initialJobId: string | null;
  defaultProvider: ProviderId;
  judgeModels: Record<ProviderId, string>;
  extractModels: Record<ProviderId, string>;
  embeddingLabel: string;
  limits: UploadLimits & { concurrency: number };
}

function SectionTitle({ n, children }: { n: number; children: string }) {
  return (
    <h2 className="m-0 text-[15px] font-bold text-fg">
      <span className="text-accent-text">{n}</span> · {children}
    </h2>
  );
}

/** Screen resumes: pick an existing open job, upload, consent, choose a model, run. */
export function ScreenResumesForm(props: ScreenResumesFormProps) {
  const { jobs, limits } = props;
  const router = useRouter();

  const [jobId, setJobId] = useState(() => {
    const preferred = jobs.find((j) => j.id === props.initialJobId && j.requirements.length > 0);
    return (preferred ?? jobs.find((j) => j.requirements.length > 0))?.id ?? "";
  });
  const [files, setFiles] = useState<File[]>([]);
  const [consent, setConsent] = useState(false);
  const [includePool, setIncludePool] = useState(false);
  const [provider, setProvider] = useState<ProviderId>(props.defaultProvider);
  const [judgeModel, setJudgeModel] = useState(props.judgeModels[props.defaultProvider]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const job = jobs.find((j) => j.id === jobId) ?? null;
  const requirements = job?.requirements ?? [];

  const blockers = [
    !job ? "Pick a job" : null,
    files.length === 0 ? "Add at least one resume" : null,
    !consent ? "Confirm that applicants agreed to data processing" : null,
  ].filter((b): b is string => b !== null);
  // With pool matches the count is an upper bound: fewer than 20 past applicants may qualify.
  const calls = estimateJudgeCalls(files.length + (includePool ? MAX_POOL_ADD : 0), requirements);

  function chooseProvider(next: ProviderId) {
    setProvider(next);
    setJudgeModel(props.judgeModels[next]);
  }

  async function run() {
    if (!job) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      files.forEach((file) => form.append("files", file));
      form.append("consent", "true");
      form.append("jobId", job.id);
      if (includePool) form.append("includePool", "true");
      form.append("provider", provider);
      form.append("model", judgeModel);
      form.append("extractModel", props.extractModels[provider]);

      const started = await requestJson<{ runId: string; jobId: string }>(
        "/api/runs",
        { method: "POST", body: form },
        "Could not start the screening.",
      );
      router.push(`/jobs/${started.jobId}/screening/${started.runId}`);
    } catch (err) {
      setError(errorMessage(err, "Could not start the screening."));
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-[22px]">
      <div className="flex min-w-0 flex-[3_1_560px] flex-col gap-5">
        <header>
          <h1 className="m-0 font-display text-[28px] font-bold text-fg">Screen resumes</h1>
          <p className="mt-1 text-sm text-muted">
            Pick a job, upload resumes, choose a model, run. Jobs are managed in Jobs.
          </p>
        </header>

        <Card className="p-5">
          <SectionTitle n={1}>Job</SectionTitle>
          <div className="mt-3.5">
            <Field label="Screen against" htmlFor="screen-job">
              <Select id="screen-job" value={jobId} onChange={(e) => setJobId(e.target.value)} disabled={busy}>
                {job ? null : <option value="">Pick a job</option>}
                {jobs.map((j) => (
                  <option key={j.id} value={j.id} disabled={j.requirements.length === 0}>
                    {j.title}
                    {j.requirements.length === 0 ? " (no requirements yet)" : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="mt-2 text-[13px] text-muted">
              Only open jobs are listed. Need a new job or different weights?{" "}
              <Link href="/jobs" className="font-semibold text-accent-text hover:underline">
                Manage jobs
              </Link>
            </p>
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionTitle n={2}>Requirements this run uses</SectionTitle>
            {job ? (
              <Link href={`/jobs?edit=${job.id}`} className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent-text hover:underline">
                Edit in Jobs
              </Link>
            ) : null}
          </div>
          <RequirementChips requirements={requirements} />
          {job ? (
            <p className="mt-2.5 text-xs text-muted">
              Read-only here, snapshot of requirements v{job.requirementsVersion}. Must-haves rated 2 or lower gate the candidate.
            </p>
          ) : null}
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
            {files.length} {files.length === 1 ? "resume" : "resumes"} · {requirements.length}{" "}
            {requirements.length === 1 ? "requirement" : "requirements"}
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
