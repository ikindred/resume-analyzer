import type { ReactNode } from "react";
import { cx } from "@/lib/ui/cx";
import { Card } from "@/components/ui/Card";

type ValueTone = "default" | "accent" | "gate";

const VALUE_TONE: Readonly<Record<ValueTone, string>> = {
  default: "text-fg",
  accent: "text-accent-text",
  gate: "text-gate",
};

interface StatTileProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: ValueTone;
}

export function StatTile({ label, value, hint, tone = "default" }: StatTileProps) {
  return (
    <Card as="div" className="p-[18px]">
      <div className="text-xs font-semibold uppercase tracking-[0.06em] text-muted">{label}</div>
      <div className={cx("mt-1.5 font-display text-[32px] font-bold leading-tight", VALUE_TONE[tone])}>
        {value}
      </div>
      {hint ? <div className="text-xs text-muted">{hint}</div> : null}
    </Card>
  );
}
