export interface ProviderOption<T extends string> {
  id: T;
  label: string;
}

interface ProviderToggleProps<T extends string> {
  name: string;
  legend: string;
  options: ReadonlyArray<ProviderOption<T>>;
  value: T;
  onChange: (value: T) => void;
}

/** Segmented control built from real radio inputs (keyboard: arrow keys move the selection). */
export function ProviderToggle<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
}: ProviderToggleProps<T>) {
  return (
    <fieldset className="m-0 grid grid-cols-2 gap-1 rounded-control bg-subtle p-1">
      <legend className="sr-only">{legend}</legend>
      {options.map((option) => (
        <label key={option.id} className="relative block">
          <input
            type="radio"
            name={name}
            value={option.id}
            checked={option.id === value}
            onChange={() => onChange(option.id)}
            className="peer sr-only"
          />
          <span className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg text-sm font-semibold text-muted transition peer-checked:bg-surface peer-checked:text-fg peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-text">
            {option.label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
