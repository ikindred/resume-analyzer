import Link from "next/link";
import { notFound } from "next/navigation";
import { CandidateActions } from "@/components/candidate/CandidateActions";
import { CriterionList } from "@/components/candidate/CriterionList";
import { InterviewQuestionsCard } from "@/components/candidate/InterviewQuestionsCard";
import { RecommendationBadge } from "@/components/jobs/ScreeningReport";
import { RECOMMENDATION_LABEL } from "@/lib/scoring/recommendation";
import { Card, Chip, Notice, ScoreRing, StatusPill } from "@/components/ui";
import { getPool } from "@/lib/db";
import { formatMonths, formatYears } from "@/lib/format";
import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { loadPageData } from "@/lib/pageData";
import { getApplicationDetail } from "@/lib/records/applicationDetail";
import { listInterviewQuestions } from "@/lib/records/interviewQuestions";
import { getJobOverview } from "@/lib/records/jobs";
import { buildCriterionViews } from "@/lib/screening/criterionViews";
import { toResumeAnalysis } from "@/lib/screening/pdfView";
import { isUuid } from "@/lib/screening/runForm";
import { displayName } from "@/lib/screening/shortlistRows";
import { narrative, readGates } from "@/lib/screening/summaryView";

export const dynamic = "force-dynamic";

interface CandidatePageProps {
  params: { id: string; appId: string };
}

function BulletList({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="mt-1 text-sm text-muted">{empty}</p>;
  return (
    <ul className="m-0 mt-1 list-disc space-y-1 pl-5 text-sm leading-normal text-body">
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}

export default async function CandidatePage({ params }: CandidatePageProps) {
  if (!isUuid(params.id) || !isUuid(params.appId)) notFound();

  const result = await loadPageData("candidate", async () => {
    const db = getPool();
    const detail = await getApplicationDetail(db, params.appId);
    if (!detail) return null;
    const overview = await getJobOverview(db, detail.job.id);
    // Optional extra: until migration 008 is applied the table is missing, and the page must still render.
    const questions = await listInterviewQuestions(db, params.appId).catch((err: unknown) => {
      console.error("[candidate] interview questions unavailable", err);
      return [];
    });
    return { detail, questions, criteria: overview?.criteria ?? EMPTY_HR_CRITERIA };
  });

  if (!result.ok) {
    return (
      <Notice tone="danger" role="alert">
        {result.error}
      </Notice>
    );
  }
  if (!result.data || result.data.detail.job.id !== params.id) notFound();

  const { detail, criteria } = result.data;
  const { item, contact } = detail;
  const name = displayName(item);
  const views = buildCriterionViews(detail.requirements, item.criteria ?? [], detail.chunks);
  const analysis = toResumeAnalysis({
    item,
    requirements: detail.requirements,
    chunks: detail.chunks,
    contact: { email: contact.email, phone: contact.phone, location: contact.location },
  });
  const { strengths, concerns } = narrative(item.summary);
  const gates = readGates(item.summary);
  const contactLine = [contact.email, contact.phone, contact.location].filter(Boolean).join(" · ");
  const subtitle = [
    item.latestTitle,
    `Rank #${item.reportRank} of ${detail.screenedCount}`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-[13px] text-muted">
        <Link href="/jobs" className="text-accent-text underline">Jobs</Link> /{" "}
        <Link href={`/jobs/${detail.job.id}`} className="text-accent-text underline">{detail.job.title}</Link> / {name}
      </nav>

      <Card className="flex flex-wrap items-center justify-between gap-6 px-6 py-[22px]">
        <div className="flex items-center gap-[18px]">
          <ScoreRing score={item.rankScore} />
          <div className="min-w-0">
            <h1 className="m-0 font-display text-[26px] font-bold text-fg">{name}</h1>
            <div className="mt-0.5 text-sm text-muted">{subtitle}</div>
            {contactLine ? <div className="mt-0.5 break-words text-[13px] text-muted">{contactLine}</div> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              {item.mustTotal > 0 ? (
                item.mustMet === item.mustTotal ? (
                  <Chip tone="ok" className="px-2.5 py-1 text-xs font-semibold">All must-haves met</Chip>
                ) : (
                  <Chip tone="gate" className="px-2.5 py-1 text-xs font-semibold">
                    {item.mustMet} of {item.mustTotal} must-haves met
                  </Chip>
                )
              ) : null}
              <RecommendationBadge tier={item.recommendation} />
              <StatusPill status={item.status} />
              {detail.otherApplications > 0 ? (
                <Chip tone="neutral" className="px-2.5 py-1 text-xs font-semibold">
                  Also applied: {detail.otherApplications} other {detail.otherApplications === 1 ? "job" : "jobs"}
                </Chip>
              ) : null}
            </div>
          </div>
        </div>
        <CandidateActions
          applicationId={item.applicationId}
          candidateId={item.candidateId}
          resumeId={item.resumeId}
          jobId={detail.job.id}
          status={item.status}
          rating={item.recruiterRating}
          analysis={analysis}
          criteria={criteria}
        />
      </Card>

      <Notice tone={item.recommendation === "not_for_interview" ? "danger" : item.recommendation === "highly_recommended" ? "ok" : "info"}>
        <p className="m-0 font-semibold">
          {RECOMMENDATION_LABEL[item.recommendation]}: {item.recommendationReason}
        </p>
        {item.lacking.must.length + item.lacking.facts.length > 0 ? (
          <p className="m-0 mt-1">Lacking: {[...item.lacking.must, ...item.lacking.facts].join(", ")}.</p>
        ) : null}
        {item.lacking.nice.length > 0 ? (
          <p className="m-0 mt-1">Nice-to-have lacking: {item.lacking.nice.join(", ")}.</p>
        ) : null}
      </Notice>

      {item.stale ? (
        <Notice tone="gate" role="status">
          Scored against requirements v{item.requirementsVersion}; the job is now on v{detail.currentRequirementsVersion}.
          These ratings are out of date until you re-score from the job page.
        </Notice>
      ) : null}

      {gates.failed.length > 0 || gates.unknown.length > 0 ? (
        <Notice tone="gate" role="status">
          {gates.failed.length > 0 ? <p className="m-0 font-semibold">Screening gates not met: {gates.failed.join("; ")}.</p> : null}
          {gates.unknown.length > 0 ? <p className="m-0">Could not be checked (dates not readable): {gates.unknown.join("; ")}.</p> : null}
        </Notice>
      ) : null}

      <div className="flex flex-wrap items-start gap-[22px]">
        <Card className="min-w-0 flex-[3_1_520px] overflow-hidden">
          <div className="flex flex-wrap justify-between gap-3 border-b border-line px-5 py-4">
            <h2 className="m-0 text-[15px] font-bold text-fg">Criterion scores</h2>
            <span className="text-xs text-muted">Tap a criterion to expand the resume text it cites</span>
          </div>
          <CriterionList views={views} totalYears={item.facts.totalYears} />
        </Card>

        <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-[22px]">
          <Card className="px-5 py-[18px]">
            <h2 className="m-0 mb-3 text-[15px] font-bold text-fg">Computed facts</h2>
            <dl className="m-0 grid grid-cols-3 gap-3">
              {/* dt before dd in the DOM (valid list semantics); the value is shown above the label. */}
              <div className="flex flex-col-reverse">
                <dt className="text-xs text-muted">Years exp.</dt>
                <dd className="m-0 font-display text-2xl font-bold text-fg">{formatYears(item.facts.totalYears)}</dd>
              </div>
              <div className="flex flex-col-reverse">
                <dt className="text-xs text-muted">Companies</dt>
                <dd className="m-0 font-display text-2xl font-bold text-fg">{item.facts.companyCount ?? "—"}</dd>
              </div>
              <div className="flex flex-col-reverse">
                <dt className="text-xs text-muted">Longest gap</dt>
                <dd className="m-0 font-display text-2xl font-bold text-fg">{formatMonths(item.facts.longestGapMonths)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted">
              From parsed dates, not estimated by the model.
              {item.facts.totalYears === null ? " Some employment dates could not be read, so years and gaps are unknown." : ""}
            </p>
          </Card>

          <Card className="px-5 py-[18px]">
            <h2 className="m-0 mb-2.5 text-[15px] font-bold text-fg">Summary</h2>
            <h3 className="m-0 text-[13px] font-bold text-ok-text">Strengths</h3>
            <BulletList items={strengths} empty="No strengths were recorded." />
            <h3 className="m-0 mt-3 text-[13px] font-bold text-gate-text">Concerns</h3>
            <BulletList items={concerns} empty="No concerns were recorded." />
          </Card>

          <InterviewQuestionsCard applicationId={item.applicationId} initial={result.data.questions} />
        </div>
      </div>
    </>
  );
}
