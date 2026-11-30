"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Card, Chip, ScoreBar, StatusPill } from "@/components/ui";
import { buildShortlistCsv, shortlistCsvFileName } from "@/lib/csvExport";
import { displayName, sourceLabel, type ShortlistRow } from "@/lib/screening/shortlistRows";
import { cx } from "@/lib/ui/cx";
import { downloadTextFile } from "@/lib/ui/download";
import { formatYears } from "@/lib/format";

type View = "passed" | "gated";

interface ShortlistTableProps {
  jobId: string;
  jobTitle: string;
  rows: ShortlistRow[];
}

const TOGGLE =
  "inline-flex min-h-11 items-center rounded-lg border px-3 text-[13px] font-semibold transition";

const mustText = (row: ShortlistRow): string =>
  row.mustTotal === 0 ? "—" : `${row.mustMet} / ${row.mustTotal}`;

const mustClass = (row: ShortlistRow): string =>
  row.mustTotal === 0 || row.mustMet === row.mustTotal ? "text-ok-text" : "text-gate-text";

/** Scored before the requirements last changed: the number is real but out of date until Re-score. */
function StaleChip({ stale }: { stale: boolean }) {
  if (!stale) return null;
  return (
    <div className="mt-1">
      <Chip tone="gate" className="px-2 py-0.5 text-[11px] font-bold">
        Stale score
      </Chip>
    </div>
  );
}

export function ShortlistTable({ jobId, jobTitle, rows }: ShortlistTableProps) {
  const [view, setView] = useState<View>("passed");
  const passed = rows.filter((r) => !r.gated);
  const gated = rows.filter((r) => r.gated);
  const visible = view === "passed" ? passed : gated;
  const href = (row: ShortlistRow) => `/jobs/${jobId}/candidates/${row.applicationId}`;

  const exportCsv = () =>
    downloadTextFile(shortlistCsvFileName(jobTitle), buildShortlistCsv(rows));

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <h2 className="m-0 text-[15px] font-bold text-fg">Ranked shortlist</h2>
        <div className="flex flex-wrap gap-1.5">
          <div role="group" aria-label="Show candidates" className="flex gap-1.5">
            <button
              type="button"
              aria-pressed={view === "passed"}
              onClick={() => setView("passed")}
              className={cx(TOGGLE, view === "passed" ? "border-primary bg-primary text-primary-fg" : "border-line-strong bg-surface text-fg hover:bg-subtle")}
            >
              Passed gate ({passed.length})
            </button>
            <button
              type="button"
              aria-pressed={view === "gated"}
              onClick={() => setView("gated")}
              className={cx(TOGGLE, view === "gated" ? "border-primary bg-primary text-primary-fg" : "border-line-strong bg-surface text-fg hover:bg-subtle")}
            >
              Gated ({gated.length})
            </button>
          </div>
          <Button onClick={exportCsv} disabled={rows.length === 0} className="min-h-11 px-3 text-[13px]">
            Export CSV
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="px-5 py-8 text-sm text-muted">
          {rows.length === 0
            ? "No candidates screened yet. Upload resumes to start."
            : view === "passed"
              ? "Nobody passed the must-have gate."
              : "Nobody was gated."}
        </p>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <caption className="sr-only">
                Candidates ranked by score, {view === "passed" ? "passed the gate" : "gated"}
              </caption>
              <thead>
                <tr className="text-left text-xs uppercase tracking-[0.05em] text-muted">
                  <th scope="col" className="px-5 py-3 font-semibold">#</th>
                  <th scope="col" className="px-2 py-3 font-semibold">Candidate</th>
                  <th scope="col" className="px-2 py-3 font-semibold">Score</th>
                  <th scope="col" className="px-2 py-3 font-semibold">Must-haves</th>
                  <th scope="col" className="px-2 py-3 font-semibold">YOE</th>
                  <th scope="col" className="px-2 py-3 font-semibold">Source</th>
                  <th scope="col" className="px-5 py-3 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.applicationId} className="border-t border-divider hover:bg-accent-soft/50">
                    <td className="px-5 py-3 font-display font-bold text-muted">{row.rank}</td>
                    <td className="px-2 py-3">
                      <Link href={href(row)} className="inline-flex min-h-11 items-center font-semibold text-fg hover:text-accent-text hover:underline">
                        {displayName(row)}
                      </Link>
                      {row.title ? <div className="text-xs text-muted">{row.title}</div> : null}
                    </td>
                    <td className="px-2 py-3">
                      <ScoreBar score={row.rankScore} gated={row.gated} />
                      <StaleChip stale={row.stale} />
                    </td>
                    <td className={cx("px-2 py-3 text-[13px] font-semibold", mustClass(row))}>{mustText(row)}</td>
                    <td className="px-2 py-3">{formatYears(row.totalYears)}</td>
                    <td className="px-2 py-3 text-[13px] text-muted">{sourceLabel(row.source)}</td>
                    <td className="px-5 py-3"><StatusPill status={row.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="m-0 list-none divide-y divide-divider p-0 md:hidden">
            {visible.map((row) => (
              <li key={row.applicationId} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={href(row)} className="inline-flex min-h-11 items-center font-semibold text-fg hover:text-accent-text hover:underline">
                      <span className="mr-2 font-display text-muted">#{row.rank}</span>
                      {displayName(row)}
                    </Link>
                    {row.title ? <div className="text-xs text-muted">{row.title}</div> : null}
                  </div>
                  <StatusPill status={row.status} />
                </div>
                <ScoreBar score={row.rankScore} gated={row.gated} />
                <StaleChip stale={row.stale} />
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
                  <span>
                    Must-haves <b className={mustClass(row)}>{mustText(row)}</b>
                  </span>
                  <span>YOE {formatYears(row.totalYears)}</span>
                  <span>{sourceLabel(row.source)}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="border-t border-line px-5 py-3 text-xs text-muted">
        Scores are computed in code from weighted per-criterion ratings. Same inputs, same order.
      </p>
    </Card>
  );
}
