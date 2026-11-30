"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Card, Chip } from "@/components/ui";
import { buildShortlistCsv, shortlistCsvFileName } from "@/lib/csvExport";
import { formatYears } from "@/lib/format";
import { RECOMMENDATION_LABEL, type Recommendation } from "@/lib/scoring/recommendation";
import { displayName, sourceLabel, type ShortlistRow } from "@/lib/screening/shortlistRows";
import type { Tone } from "@/lib/ui/tones";
import { cx } from "@/lib/ui/cx";
import { downloadTextFile } from "@/lib/ui/download";

interface ScreeningReportProps {
  jobId: string;
  jobTitle: string;
  /** Already in report order (best recommendation first, then score). */
  rows: ShortlistRow[];
}

type Filter = "all" | Recommendation;

const TIERS: ReadonlyArray<Recommendation> = ["highly_recommended", "for_interview", "not_for_interview"];

const TIER_TONE: Readonly<Record<Recommendation, Tone>> = {
  highly_recommended: "ok",
  for_interview: "info",
  not_for_interview: "danger",
};

const NICE_SHOWN = 4;

const TOGGLE = "inline-flex min-h-11 items-center rounded-lg border px-3 text-[13px] font-semibold transition";

export function RecommendationBadge({ tier }: { tier: Recommendation }) {
  return (
    <Chip tone={TIER_TONE[tier]} className="px-3 py-1 text-xs font-bold">
      {RECOMMENDATION_LABEL[tier]}
    </Chip>
  );
}

/** "Lacking: Python, NoSQL" (must-haves and screening limits); nice-to-haves are shorter and quieter. */
function Lacking({ row }: { row: ShortlistRow }) {
  const key = [...row.lacking.must, ...row.lacking.facts];
  const nice = row.lacking.nice;
  if (key.length === 0 && nice.length === 0) {
    return <p className="m-0 text-[13px] text-ok-text">Nothing lacking on the must-haves.</p>;
  }
  return (
    <div className="flex flex-col gap-0.5 text-[13px]">
      {key.length > 0 ? (
        <p className="m-0 text-fg">
          <span className="font-semibold text-gate-text">Lacking: </span>
          {key.join(", ")}
        </p>
      ) : null}
      {nice.length > 0 ? (
        <p className="m-0 text-muted">
          Nice-to-have lacking: {nice.slice(0, NICE_SHOWN).join(", ")}
          {nice.length > NICE_SHOWN ? ` +${nice.length - NICE_SHOWN} more` : ""}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The screening report: every candidate in ONE ranked list (1 = best), each with a recommendation,
 * the reason, and what they are lacking. The order and tier come from code; the AI only supplied
 * the per-criterion ratings and its overall fit read.
 */
export function ScreeningReport({ jobId, jobTitle, rows }: ScreeningReportProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const count = (tier: Recommendation) => rows.filter((r) => r.recommendation === tier).length;
  const visible = filter === "all" ? rows : rows.filter((r) => r.recommendation === filter);

  const exportCsv = () => downloadTextFile(shortlistCsvFileName(jobTitle), buildShortlistCsv(rows));

  return (
    <Card className="overflow-hidden print:border-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="m-0 text-[15px] font-bold text-fg">Screening report</h2>
          <p className="m-0 mt-0.5 text-[13px] text-muted">
            {rows.length === 0
              ? "No candidates screened yet."
              : `${rows.length} screened · ${count("highly_recommended")} highly recommended · ${count("for_interview")} for interview · ${count("not_for_interview")} not for interview`}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 print:hidden">
          <Button onClick={() => window.print()} disabled={rows.length === 0} className="min-h-11 px-3 text-[13px]">
            Print / Save as PDF
          </Button>
          <Button onClick={exportCsv} disabled={rows.length === 0} className="min-h-11 px-3 text-[13px]">
            Export CSV
          </Button>
        </div>
      </div>

      {rows.length > 0 ? (
        <div role="group" aria-label="Show candidates" className="flex flex-wrap gap-1.5 border-b border-line px-5 py-3 print:hidden">
          {(["all", ...TIERS] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cx(
                TOGGLE,
                filter === value
                  ? "border-primary bg-primary text-primary-fg"
                  : "border-line-strong bg-surface text-fg hover:bg-subtle",
              )}
            >
              {value === "all" ? `All (${rows.length})` : `${RECOMMENDATION_LABEL[value]} (${count(value)})`}
            </button>
          ))}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <p className="px-5 py-8 text-sm text-muted">
          {rows.length === 0 ? "Upload resumes to start." : "Nobody in this group."}
        </p>
      ) : (
        <ol className="m-0 list-none divide-y divide-divider p-0">
          {visible.map((row) => (
            <li key={row.applicationId} className="flex flex-wrap items-start gap-x-5 gap-y-2 px-5 py-4 print:break-inside-avoid">
              <div className="w-10 shrink-0 text-center font-display text-2xl font-bold text-muted">#{row.rank}</div>
              <div className="min-w-0 flex-[1_1_320px]">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/jobs/${jobId}/candidates/${row.applicationId}`}
                    className="text-base font-bold text-fg hover:text-accent-text hover:underline"
                  >
                    {displayName(row)}
                  </Link>
                  <RecommendationBadge tier={row.recommendation} />
                  {row.stale ? (
                    <Chip tone="gate" className="px-2 py-0.5 text-[11px] font-bold">
                      Stale score
                    </Chip>
                  ) : null}
                </div>
                {row.title ? <div className="text-xs text-muted">{row.title}</div> : null}
                <p className="m-0 mt-1.5 text-sm text-body">{row.recommendationReason}</p>
                <div className="mt-1.5">
                  <Lacking row={row} />
                </div>
              </div>
              <dl className="m-0 flex shrink-0 gap-5 text-right">
                <div>
                  <dt className="text-xs text-muted">Score</dt>
                  <dd className="m-0 font-display text-xl font-bold text-fg">{Math.round(row.rankScore)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Must-haves</dt>
                  <dd className="m-0 font-display text-xl font-bold text-fg">
                    {row.mustTotal === 0 ? "—" : `${row.mustMet}/${row.mustTotal}`}
                  </dd>
                </div>
                <div className="print:hidden">
                  <dt className="text-xs text-muted">Experience</dt>
                  <dd className="m-0 font-display text-xl font-bold text-fg">{formatYears(row.totalYears)}</dd>
                </div>
                <div className="hidden md:block print:hidden">
                  <dt className="text-xs text-muted">Source</dt>
                  <dd className="m-0 text-[13px] font-semibold text-body">{sourceLabel(row.source)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ol>
      )}

      <p className="border-t border-line px-5 py-3 text-xs text-muted">
        Recommendations come from the weighted ratings in code: highly recommended needs a very strong score with at most a tiny share of must-haves lacking; for interview allows some gaps (listed); not for interview means many gaps, a low score, a failed screening limit or a weak overall fit.
      </p>
    </Card>
  );
}
