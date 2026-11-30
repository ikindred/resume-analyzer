"use client";

import { useState } from "react";
import { EvidenceQuote, RatingDots } from "@/components/ui";
import { formatYears } from "@/lib/format";
import type { CriterionView } from "@/lib/screening/criterionViews";
import { cx } from "@/lib/ui/cx";
import { kindLabel, kindTone, TONE_TEXT } from "@/lib/ui/tones";

interface CriterionListProps {
  views: CriterionView[];
  /** Computed years of experience, quoted on the experience row. */
  totalYears: number | null;
}

const panelId = (requirementId: string): string => `evidence-${requirementId}`;

/** Select a criterion to expand the resume text it cites, right under its row. */
export function CriterionList({ views, totalYears }: CriterionListProps) {
  const [openId, setOpenId] = useState<string | null>(null);

  if (views.length === 0) {
    return <p className="px-5 py-6 text-sm text-muted">No criterion scores were recorded for this candidate.</p>;
  }

  return (
    <ul className="m-0 list-none p-0">
      {views.map((view) => {
        const isOpen = view.requirementId === openId;
        return (
          <li key={view.requirementId} className="border-t border-divider first:border-t-0">
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId(view.requirementId)}
              onClick={() => setOpenId(isOpen ? null : view.requirementId)}
              className={cx(
                "flex min-h-11 w-full items-center gap-3.5 px-5 py-3 text-left transition",
                isOpen ? "bg-accent-soft" : "bg-surface hover:bg-subtle",
              )}
            >
              <span aria-hidden className="w-3 text-xs text-muted">
                {isOpen ? "▾" : "▸"}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cx("text-[11px] font-bold uppercase tracking-[0.05em]", TONE_TEXT[kindTone(view.kind)])}>
                  {kindLabel(view.kind)} ×{view.weight}
                </span>
                <span className="block text-sm font-semibold text-fg">{view.label}</span>
              </span>
              <span className="hidden w-20 text-xs text-muted sm:block">
                conf {view.confidence === null ? "—" : view.confidence.toFixed(2)}
              </span>
              <RatingDots rating={view.rating} />
              <span className="w-10 text-right font-display font-bold text-fg">{view.rating}/5</span>
            </button>

            {isOpen ? (
              <div id={panelId(view.requirementId)} className="border-t border-line bg-ground px-5 py-4">
                <div className="text-xs font-bold uppercase tracking-[0.05em] text-muted">Evidence</div>
                <p className="mt-1.5 text-sm text-body">
                  {view.rationale || "No rationale was recorded."}{" "}
                  <span className="text-muted">
                    (Confidence {view.confidence === null ? "unknown" : view.confidence.toFixed(2)})
                  </span>
                </p>
                {view.computed ? (
                  <EvidenceQuote tag="#facts">
                    Computed from parsed employment dates: {formatYears(totalYears)} years. Not estimated by the model.
                  </EvidenceQuote>
                ) : view.chunks.length > 0 ? (
                  view.chunks.map((chunk) => (
                    <EvidenceQuote key={chunk.id} tag={chunk.tag}>
                      <span className="whitespace-pre-line">{chunk.text}</span>
                    </EvidenceQuote>
                  ))
                ) : (
                  <p className="mt-2.5 text-sm text-muted">
                    No resume text was cited{view.rating <= 2 ? ": nothing in the resume supports this requirement." : "."}
                  </p>
                )}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
