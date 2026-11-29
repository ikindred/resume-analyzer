"use client";

interface ConsentCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

/** Required before any upload: the recruiter confirms applicants agreed to data processing (RA 10173). */
export function ConsentCheckbox({ checked, onChange, disabled }: ConsentCheckboxProps) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 dark:border-white/15 dark:bg-white/5 dark:text-slate-200">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 accent-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />
      <span>
        Applicants agreed to data processing. Their resume and contact details are stored
        and deleted automatically after the retention period.
      </span>
    </label>
  );
}
