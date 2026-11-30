import { ScreenResumesForm } from "@/components/screening/ScreenResumesForm";
import { Button, Card, Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { getScreeningConcurrency, MAX_RESUME_BYTES, MAX_RESUME_FILES } from "@/lib/ingest/limits";
import { loadPageData } from "@/lib/pageData";
import { listOpenJobsForScreen } from "@/lib/records/jobs";
import { isUuid } from "@/lib/screening/runForm";
import { configuredEmbeddingModel } from "@/lib/settings/pricing";
import { defaultModelsByProvider, loadEffectiveEnv, resolveEffective } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Screen resumes · ResumeIQ" };

interface ScreenPageProps {
  searchParams: { jobId?: string };
}

export default async function ScreenPage({ searchParams }: ScreenPageProps) {
  const [env, jobs] = await Promise.all([
    loadEffectiveEnv(),
    loadPageData("screen", () => listOpenJobsForScreen(getPool())),
  ]);
  const settings = resolveEffective(env);
  const defaults = defaultModelsByProvider(env);
  const embeddingModel = configuredEmbeddingModel();
  const embeddingProvider = (env.EMBEDDING_PROVIDER ?? "openai").trim() === "voyage" ? "Voyage" : "OpenAI";

  if (!jobs.ok) {
    return (
      <Notice tone="danger" role="alert">
        {jobs.error}
      </Notice>
    );
  }

  if (jobs.data.length === 0) {
    return (
      <>
        <header>
          <h1 className="m-0 font-display text-[28px] font-bold text-fg">Screen resumes</h1>
          <p className="mt-1 text-sm text-muted">Pick a job, upload resumes, choose a model, run.</p>
        </header>
        <Card className="p-6">
          <h2 className="m-0 text-[15px] font-bold text-fg">No open jobs yet</h2>
          <p className="mt-1 text-sm text-muted">Resumes are screened against a job. Add one in Jobs first.</p>
          <div className="mt-4">
            <Button href="/jobs" variant="primary">
              Go to Jobs
            </Button>
          </div>
        </Card>
      </>
    );
  }

  return (
    <ScreenResumesForm
      jobs={jobs.data}
      initialJobId={isUuid(searchParams.jobId) ? searchParams.jobId : null}
      defaultProvider={settings.provider}
      judgeModels={defaults.judge}
      extractModels={defaults.extract}
      embeddingLabel={`${embeddingModel ?? "not configured"} (${embeddingProvider})`}
      limits={{ maxFiles: MAX_RESUME_FILES, maxBytes: MAX_RESUME_BYTES, concurrency: getScreeningConcurrency() }}
    />
  );
}
