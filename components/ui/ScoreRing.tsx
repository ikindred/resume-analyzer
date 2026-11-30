import { clampPercent } from "@/lib/ui/tones";

interface ScoreRingProps {
  /** 0-100. */
  score: number;
}

export function ScoreRing({ score }: ScoreRingProps) {
  const pct = clampPercent(score);
  return (
    <div
      role="img"
      aria-label={`Score ${Math.round(score)} out of 100`}
      className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-full"
      style={{
        background: `conic-gradient(rgb(var(--accent)) 0 ${pct}%, rgb(var(--track)) ${pct}% 100%)`,
      }}
    >
      <div
        aria-hidden="true"
        className="flex h-[60px] w-[60px] items-center justify-center rounded-full bg-surface font-display text-[22px] font-bold text-fg"
      >
        {Math.round(score)}
      </div>
    </div>
  );
}
