import { cx } from "@/lib/ui/cx";
import { statusLabel, statusTone, TONE_CLASSES } from "@/lib/ui/tones";

interface StatusPillProps {
  status: string;
  className?: string;
}

export function StatusPill({ status, className }: StatusPillProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold",
        TONE_CLASSES[statusTone(status)],
        className,
      )}
    >
      {statusLabel(status)}
    </span>
  );
}
