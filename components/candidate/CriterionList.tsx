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

const PANEL_ID = "evidence-panel";

/** Pick a criterion to read the resume text it cites. */
export function CriterionList({ views, totalYears }: CriterionListProps) {
  const [selected, setSelected] = useState(0);
  const current = views[selected];

  if (views.length === 0) {
    return <p className="px-5 py-6 text-sm text-muted">No criterion scores were recorded for this candidate.</p>;
  }

  return (
    <div>
      <ul className="m-0 list-none p-0">
        {views.map((view, index) => (
          <li key={view.requirementId} className="border-t border-divider first:border-t-0">
            <button
              type="button"
              aria-pressed={index === selected}
              aria-controls={PANEL_ID}
              onClick={() => setSelected(index)}
              className={cx(
                "flex min-h-11 w-full items-center gap-3.5 px-5 py-3 text-left transition",
                index === selected ? "bg-accent-soft" : "bg-surface hover:bg-subtle",
              )}
            >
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
          </li>
        ))}
      </ul>

      <div id={PANEL_ID} aria-live="polite" className="border-t border-line bg-ground px-5 py-4">
        {current ? (
          <>
            <div className="text-xs font-bold uppercase tracking-[0.05em] text-muted">Evidence · {current.label}</div>
            <p className="mt-1.5 text-sm text-body">
              {current.rationale || "No rationale was recorded."}{" "}
              <span className="text-muted">
                (Confidence {current.confidence === null ? "unknown" : current.confidence.toFixed(2)})
              </span>
            </p>
            {current.computed ? (
              <EvidenceQuote tag="#facts">
                Computed from parsed employment dates: {formatYears(totalYears)} years. Not estimated by the model.
              </EvidenceQuote>
            ) : current.chunks.length > 0 ? (
              current.chunks.map((chunk) => (
                <EvidenceQuote key={chunk.id} tag={chunk.tag}>
                  <span className="whitespace-pre-line">{chunk.text}</span>
                </EvidenceQuote>
              ))
            ) : (
              <p className="mt-2.5 text-sm text-muted">
                No resume text was cited{current.rating <= 2 ? ": nothing in the resume supports this requirement." : "."}
              </p>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
