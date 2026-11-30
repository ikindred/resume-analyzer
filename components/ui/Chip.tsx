import type { ReactNode } from "react";
import { cx } from "@/lib/ui/cx";
import { TONE_CLASSES, type Tone } from "@/lib/ui/tones";

interface ChipProps {
  tone?: Tone;
  className?: string;
  children: ReactNode;
}

/** Read-only label (requirement kind, skill, tag). Interactive chips use `ToggleChip`. */
export function Chip({ tone = "neutral", className, children }: ChipProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

interface ToggleChipProps {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}

/** Filter chip: a real button with `aria-pressed` and a 44px target. */
export function ToggleChip({ pressed, onPressedChange, disabled, children }: ToggleChipProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={() => onPressedChange(!pressed)}
      className={cx(
        "inline-flex min-h-11 items-center rounded-full border px-4 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50",
        pressed
          ? "border-accent-text bg-accent-soft text-accent-deep"
          : "border-line-strong bg-surface text-body hover:bg-subtle",
      )}
    >
      {children}
    </button>
  );
}
