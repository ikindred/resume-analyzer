import { cx } from "@/lib/ui/cx";
import { clampPercent } from "@/lib/ui/tones";

interface ScoreBarProps {
  /** 0-100. */
  score: number;
  /** Amber bar for gated candidates. */
  gated?: boolean;
  className?: string;
}

/** The number is the content; the bar is decoration (hidden from assistive tech). */
export function ScoreBar({ score, gated = false, className }: ScoreBarProps) {
  const pct = clampPercent(score);
  return (
    <div className={cx("flex items-center gap-2.5", className)}>
      <span className="w-9 font-display font-bold text-fg">{Math.round(score)}</span>
      <div aria-hidden="true" className="h-2 max-w-[140px] flex-1 rounded-full bg-track">
        <div
          className={cx("h-2 rounded-full", gated ? "bg-gate" : "bg-accent")}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
