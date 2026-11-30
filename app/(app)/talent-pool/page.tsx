import { TalentPoolBrowser } from "@/components/talent/TalentPoolBrowser";
import { Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { loadPageData } from "@/lib/pageData";
import { listJobs } from "@/lib/records/jobs";
import { getPoolCounts, listPoolCandidates } from "@/lib/records/talentPool";
import { isUuid } from "@/lib/screening/runForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Talent pool · ResumeIQ" };

interface TalentPoolPageProps {
  searchParams: { jobId?: string };
}

export default async function TalentPoolPage({ searchParams }: TalentPoolPageProps) {
  const result = await loadPageData("talent-pool", async () => {
    const db = getPool();
    const [candidates, counts, jobs] = await Promise.all([
      listPoolCandidates(db),
      getPoolCounts(db),
      listJobs(db),
    ]);
    return { candidates, counts, jobs };
  });

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="m-0 font-display text-[28px] font-bold text-fg">Talent pool</h1>
          <p className="mt-1 text-sm text-muted">Every applicant you&apos;ve screened, searchable by meaning and keyword</p>
        </div>
        {result.ok ? (
          <div className="text-[13px] text-muted">
            {result.data.counts.candidates} candidates · {result.data.counts.resumesIndexed} resumes indexed
          </div>
        ) : null}
      </header>

      {!result.ok ? (
        <Notice tone="danger" role="alert">
          {result.error}
        </Notice>
      ) : (
        <TalentPoolBrowser
          candidates={result.data.candidates}
          counts={result.data.counts}
          jobs={result.data.jobs.filter((j) => j.status === "open").map((j) => ({ id: j.id, title: j.title }))}
          initialJobId={isUuid(searchParams.jobId) ? searchParams.jobId : ""}
        />
      )}
    </>
  );
}
