import { notFound } from "next/navigation";
import { NewScreeningForm } from "@/components/screening/NewScreeningForm";
import { Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { EMPTY_HR_CRITERIA, type HrCriteria } from "@/lib/hrCriteria";
import { getScreeningConcurrency, MAX_RESUME_BYTES, MAX_RESUME_FILES } from "@/lib/ingest/limits";
import { loadPageData } from "@/lib/pageData";
import { getJobOverview, getJobRequirements } from "@/lib/records/jobs";
import { rowsFromDrafts, type RequirementRow } from "@/lib/screening/requirementRows";
import { isUuid } from "@/lib/screening/runForm";
import { configuredEmbeddingModel } from "@/lib/settings/pricing";
import { defaultModelsByProvider, loadEffectiveEnv, resolveEffective } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "New screening · ResumeIQ" };

interface NewScreeningPageProps {
  searchParams: { jobId?: string; cloneFrom?: string };
}

export default async function NewScreeningPage({ searchParams }: NewScreeningPageProps) {
  const sourceId = searchParams.jobId ?? searchParams.cloneFrom;
  if (sourceId !== undefined && !isUuid(sourceId)) notFound();

  const env = await loadEffectiveEnv();
  const settings = resolveEffective(env);
  const defaults = defaultModelsByProvider(env);
  const embeddingModel = configuredEmbeddingModel();
  const embeddingProvider = (env.EMBEDDING_PROVIDER ?? "openai").trim() === "voyage" ? "Voyage" : "OpenAI";

  let source: { title: string; jdText: string; criteria: HrCriteria; rows: RequirementRow[] } | null = null;
  if (sourceId) {
    const result = await loadPageData("new-screening", async () => {
      const db = getPool();
      const [overview, requirements] = await Promise.all([
        getJobOverview(db, sourceId),
        getJobRequirements(db, sourceId),
      ]);
      return overview ? { overview, requirements } : null;
    });
    if (!result.ok) {
      return (
        <Notice tone="danger" role="alert">
          {result.error}
        </Notice>
      );
    }
    if (!result.data) notFound();
    source = {
      title: result.data.overview.title,
      jdText: result.data.overview.jdText,
      criteria: result.data.overview.criteria,
      rows: rowsFromDrafts(result.data.requirements),
    };
  }

  const existing = searchParams.jobId !== undefined && source !== null;
  const notice = existing
    ? `Screening more resumes for "${source?.title}". Its criteria are locked so every candidate is judged the same way. To change them, use "Edit criteria" on the job page: it saves a new version.`
    : source
      ? `Starting from "${source.title}". Saving creates a NEW job; the original and its results stay as they are.`
      : undefined;

  return (
    <NewScreeningForm
      mode={existing ? "existing" : "new"}
      jobId={existing ? (searchParams.jobId ?? null) : null}
      initialTitle={existing ? (source?.title ?? "") : source ? `${source.title} (new version)` : ""}
      initialJobDescription={source?.jdText ?? ""}
      initialCriteria={source?.criteria ?? EMPTY_HR_CRITERIA}
      initialRows={source?.rows ?? []}
      defaultProvider={settings.provider}
      judgeModels={defaults.judge}
      extractModels={defaults.extract}
      embeddingLabel={`${embeddingModel ?? "not configured"} (${embeddingProvider})`}
      limits={{ maxFiles: MAX_RESUME_FILES, maxBytes: MAX_RESUME_BYTES, concurrency: getScreeningConcurrency() }}
      notice={notice}
    />
  );
}
