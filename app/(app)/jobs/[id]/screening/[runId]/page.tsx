import { notFound, redirect } from "next/navigation";
import { ScreeningProgress } from "@/components/screening/ScreeningProgress";
import { Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { loadPageData } from "@/lib/pageData";
import { getJobOverview } from "@/lib/records/jobs";
import { getRun } from "@/lib/records/runs";
import { isUuid } from "@/lib/screening/runForm";

export const dynamic = "force-dynamic";

interface ScreeningPageProps {
  params: { id: string; runId: string };
}

/** The wait between "Run screening" and the report. A run that already ended goes straight to the report. */
export default async function ScreeningPage({ params }: ScreeningPageProps) {
  if (!isUuid(params.id) || !isUuid(params.runId)) notFound();

  const result = await loadPageData("screening-progress", async () => {
    const db = getPool();
    const [overview, run] = await Promise.all([getJobOverview(db, params.id), getRun(db, params.runId)]);
    return { overview, run };
  });

  if (!result.ok) {
    return (
      <Notice tone="danger" role="alert">
        {result.error}
      </Notice>
    );
  }
  const { overview, run } = result.data;
  if (!overview || !run || run.jobDescriptionId !== overview.id) notFound();
  if (run.status === "done") redirect(`/jobs/${overview.id}`);

  return <ScreeningProgress runId={run.id} jobId={overview.id} jobTitle={overview.title} />;
}
