import Link from "next/link";
import { notFound } from "next/navigation";
import { RequirementChips } from "@/components/jobs/RequirementChips";
import { RescoreBanner } from "@/components/jobs/RescoreBanner";
import { RunBanner } from "@/components/jobs/RunBanner";
import { ScreeningReport } from "@/components/jobs/ScreeningReport";
import { Button, Card, Chip, Notice, StatTile } from "@/components/ui";
import { getPool } from "@/lib/db";
import { formatMoney, PHP_RATE_HINT, relativeTime } from "@/lib/format";
import { loadPageData } from "@/lib/pageData";
import { getJobOverview } from "@/lib/records/jobs";
import { getActiveRunId, getLatestDoneRunId } from "@/lib/records/runs";
import { getShortlist } from "@/lib/records/shortlist";
import { SHORTLIST_MIN_SCORE, summarizeShortlist } from "@/lib/records/shortlistStats";
import { isUuid } from "@/lib/screening/runForm";
import { toShortlistRow } from "@/lib/screening/shortlistRows";
import { getEffectiveSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

interface JobPageProps {
  params: { id: string };
  searchParams: { runId?: string };
}

export default async function JobPage({ params, searchParams }: JobPageProps) {
  if (!isUuid(params.id)) notFound();

  const result = await loadPageData("job", async () => {
    const db = getPool();
    const [overview, settings, activeRunId, latestRunId] = await Promise.all([
      getJobOverview(db, params.id),
      getEffectiveSettings(),
      getActiveRunId(db, params.id),
      getLatestDoneRunId(db, params.id),
    ]);
    // The report ranks the latest screening (the resumes just uploaded); a job with no finished run shows all.
    const shortlist = await getShortlist(db, params.id, { runId: latestRunId ?? undefined });
    return { overview, shortlist, settings, activeRunId, latestRunId };
  });

  if (!result.ok) {
    return (
      <Notice tone="danger" role="alert">
        {result.error}
      </Notice>
    );
  }
  const { overview, shortlist, settings, activeRunId, latestRunId } = result.data;
  if (!overview) notFound();

  const stats = summarizeShortlist(shortlist.items);
  // An unfinished run is picked up even without ?runId=, so a closed tab never leaves it stalled.
  const runId = isUuid(searchParams.runId) ? searchParams.runId : activeRunId;
  const costHint =
    settings.usdToPhp === null
      ? PHP_RATE_HINT
      : overview.unpricedCalls > 0
        ? `${overview.unpricedCalls} calls have no price yet`
        : "Tokens tracked per run";

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <nav aria-label="Breadcrumb" className="text-[13px] text-muted">
            <Link href="/jobs" className="text-accent-text underline">Jobs</Link> / {overview.title}
          </nav>
          <h1 className="m-0 mt-1.5 font-display text-[30px] font-bold tracking-tight text-fg">{overview.title}</h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[13px] text-muted">
            <Chip tone={overview.status === "open" ? "ok" : "neutral"} className="px-2.5 py-1 text-xs font-semibold">
              {overview.status.charAt(0).toUpperCase() + overview.status.slice(1)}
            </Chip>
            {overview.location ? <span>{overview.location}</span> : null}
            <span>Last screened {relativeTime(overview.lastScreenedAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {overview.status === "archived" ? null : (
            <>
              <Button href={`/talent-pool?jobId=${overview.id}`}>Match from talent pool</Button>
              {overview.status === "open" ? (
                <Button href={`/screen?jobId=${overview.id}`} variant="primary">
                  Upload &amp; screen
                </Button>
              ) : null}
            </>
          )}
        </div>
      </header>

      {runId ? <RunBanner runId={runId} jobId={overview.id} /> : null}
      {latestRunId ? (
        <p className="m-0 text-[13px] text-muted">
          Ranking the {shortlist.items.length} {shortlist.items.length === 1 ? "resume" : "resumes"} from the latest
          screening. Everyone screened for this job is in the{" "}
          <Link href={`/talent-pool?jobId=${overview.id}`} className="font-semibold text-accent-text hover:underline">
            Talent pool
          </Link>
          .
        </p>
      ) : null}
      {overview.staleCount > 0 && overview.status !== "archived" ? (
        <RescoreBanner
          jobId={overview.id}
          staleCount={overview.staleCount}
          requirementsVersion={overview.requirementsVersion}
        />
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <StatTile label="Screened" value={stats.screened} hint={`${stats.fromUpload} uploads · ${stats.fromPool} from pool`} />
        <StatTile label="Shortlisted" value={stats.shortlisted} tone="accent" hint={`Score ≥ ${SHORTLIST_MIN_SCORE}, all must-haves`} />
        <StatTile label="Gated" value={stats.gated} tone="gate" hint="Missed a must-have" />
        <StatTile label="Run cost" value={formatMoney(overview.costUsd, settings.usdToPhp)} hint={costHint} />
      </div>

      <Card className="px-5 py-[18px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-[15px] font-bold text-fg">
            Requirements &amp; weights{" "}
            <span className="ml-1 text-xs font-medium text-muted">v{shortlist.requirementsVersion}</span>
          </h2>
          <Link
            href={`/jobs?edit=${overview.id}`}
            className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent-text hover:underline"
          >
            Edit in Jobs
          </Link>
        </div>
        <RequirementChips requirements={shortlist.requirements} />
      </Card>

      <ScreeningReport
        jobId={overview.id}
        jobTitle={overview.title}
        rows={shortlist.items.map(toShortlistRow).sort((a, b) => a.rank - b.rank)}
      />
    </>
  );
}
