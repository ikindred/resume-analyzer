import { JobsManager, type JobRowData } from "@/components/jobs/JobsManager";
import { Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { loadPageData } from "@/lib/pageData";
import { listJobs, type JobListItem } from "@/lib/records/jobs";
import { isUuid } from "@/lib/screening/runForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Jobs · ResumeIQ" };

interface JobsPageProps {
  searchParams: { edit?: string };
}

const toRow = (job: JobListItem): JobRowData => ({
  id: job.id,
  title: job.title,
  status: job.status,
  location: job.location,
  updatedAt: job.updatedAt.toISOString(),
  requirementsVersion: job.requirementsVersion,
  requirementCount: job.requirementCount,
  kindCounts: job.kindCounts,
  applicants: job.applicants,
  stale: job.stale,
});

export default async function JobsPage({ searchParams }: JobsPageProps) {
  const result = await loadPageData("jobs", () => listJobs(getPool()));

  if (!result.ok) {
    return (
      <Notice tone="danger" role="alert">
        {result.error}
      </Notice>
    );
  }

  return (
    <JobsManager
      jobs={result.data.map(toRow)}
      initialEditId={isUuid(searchParams.edit) ? searchParams.edit : null}
    />
  );
}
