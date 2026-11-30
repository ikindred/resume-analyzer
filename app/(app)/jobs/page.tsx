import Link from "next/link";
import { Button, Card, Chip, Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { relativeTime } from "@/lib/format";
import { loadPageData } from "@/lib/pageData";
import { listJobs, type JobListItem } from "@/lib/records/jobs";

export const dynamic = "force-dynamic";
export const metadata = { title: "Jobs · ResumeIQ" };

const statusLabel = (status: string): string => status.charAt(0).toUpperCase() + status.slice(1);

function JobStatus({ status }: { status: string }) {
  return <Chip tone={status === "open" ? "ok" : "neutral"} className="px-2.5 py-1 text-xs font-semibold">{statusLabel(status)}</Chip>;
}

function JobsTable({ jobs }: { jobs: JobListItem[] }) {
  return (
    <Card className="overflow-hidden">
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <caption className="sr-only">Jobs, most recently screened first</caption>
          <thead>
            <tr className="text-left text-xs uppercase tracking-[0.05em] text-muted">
              <th scope="col" className="px-5 py-3 font-semibold">Job</th>
              <th scope="col" className="px-2 py-3 font-semibold">Status</th>
              <th scope="col" className="px-2 py-3 font-semibold">Screened</th>
              <th scope="col" className="px-2 py-3 font-semibold">Shortlisted</th>
              <th scope="col" className="px-2 py-3 font-semibold">Gated</th>
              <th scope="col" className="px-5 py-3 font-semibold">Last screened</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => (
              <tr key={job.id} className="border-t border-divider hover:bg-accent-soft/50">
                <td className="px-5 py-3">
                  <Link href={`/jobs/${job.id}`} className="inline-flex min-h-11 items-center font-semibold text-fg hover:text-accent-text hover:underline">
                    {job.title}
                  </Link>
                  {job.location ? <div className="text-xs text-muted">{job.location}</div> : null}
                </td>
                <td className="px-2 py-3"><JobStatus status={job.status} /></td>
                <td className="px-2 py-3 font-display font-bold">{job.screened}</td>
                <td className="px-2 py-3 font-display font-bold text-accent-text">{job.shortlisted}</td>
                <td className="px-2 py-3 font-display font-bold text-gate">{job.gated}</td>
                <td className="px-5 py-3 text-muted">{relativeTime(job.lastScreenedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="m-0 list-none divide-y divide-divider p-0 md:hidden">
        {jobs.map((job) => (
          <li key={job.id} className="flex flex-col gap-1.5 px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <Link href={`/jobs/${job.id}`} className="inline-flex min-h-11 items-center font-semibold text-fg hover:text-accent-text hover:underline">
                {job.title}
              </Link>
              <JobStatus status={job.status} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
              <span>{job.screened} screened</span>
              <span>{job.shortlisted} shortlisted</span>
              <span>{job.gated} gated</span>
              <span>Last screened {relativeTime(job.lastScreenedAt)}</span>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export default async function JobsPage() {
  const result = await loadPageData("jobs", () => listJobs(getPool()));

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 font-display text-[30px] font-bold tracking-tight text-fg">Jobs</h1>
          <p className="mt-1 text-sm text-muted">Every role you have screened for, with its ranked shortlist.</p>
        </div>
        <Button href="/screenings/new" variant="primary">
          New screening
        </Button>
      </header>

      {!result.ok ? (
        <Notice tone="danger" role="alert">
          {result.error}
        </Notice>
      ) : result.data.length === 0 ? (
        <Card className="p-6">
          <h2 className="m-0 text-[15px] font-bold text-fg">No jobs yet</h2>
          <p className="mt-1 text-sm text-muted">Start a screening: add a job, its requirements and a batch of resumes.</p>
          <div className="mt-4">
            <Button href="/screenings/new" variant="primary">
              New screening
            </Button>
          </div>
        </Card>
      ) : (
        <JobsTable jobs={result.data} />
      )}
    </>
  );
}
