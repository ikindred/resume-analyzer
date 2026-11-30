import { MAX_WEIGHT, MIN_WEIGHT } from "@/lib/schemas/jobs";

export { MAX_WEIGHT, MIN_WEIGHT };

interface WeightStepperProps {
  /** Requirement label, used in the accessible names of the buttons. */
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}

const BUTTON =
  "inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line-strong bg-surface text-base font-bold text-fg hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-50";

export function WeightStepper({ label, value, onChange, disabled }: WeightStepperProps) {
  return (
    <span className="flex items-center gap-1.5 text-[13px] text-muted">
      Weight
      <button
        type="button"
        aria-label={`Lower weight for ${label}`}
        disabled={disabled || value <= MIN_WEIGHT}
        onClick={() => onChange(value - 1)}
        className={BUTTON}
      >
        −
      </button>
      <output aria-label={`Weight for ${label}`} className="w-4 text-center font-bold text-fg">
        {value}
      </output>
      <button
        type="button"
        aria-label={`Raise weight for ${label}`}
        disabled={disabled || value >= MAX_WEIGHT}
        onClick={() => onChange(value + 1)}
        className={BUTTON}
      >
        +
      </button>
    </span>
  );
}
