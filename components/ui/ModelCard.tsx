interface ModelCardProps {
  name: string;
  value: string;
  label: string;
  note: string;
  tag: string;
  selected: boolean;
  onSelect: () => void;
}

/** One selectable model. `name` is the radio group name, `label` the model's display name. */
export function ModelCard({ name, value, label, note, tag, selected, onSelect }: ModelCardProps) {
  return (
    <label className="relative block">
      <input
        type="radio"
        name={name}
        value={value}
        checked={selected}
        onChange={onSelect}
        className="peer sr-only"
      />
      <span className="flex min-h-11 cursor-pointer items-center gap-3 rounded-control border-2 border-line bg-surface px-3.5 py-3 text-left text-fg transition peer-checked:border-accent-text peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-text">
        <span
          aria-hidden="true"
          className={
            selected
              ? "h-4 w-4 shrink-0 rounded-full border-2 border-accent-text bg-accent-text"
              : "h-4 w-4 shrink-0 rounded-full border-2 border-line-strong bg-surface"
          }
        />
        <span className="flex-1">
          <span className="block text-sm font-semibold">{label}</span>
          <span className="text-xs text-muted">{note}</span>
        </span>
        <span className="rounded-md bg-subtle px-[7px] py-0.5 text-[11px] font-bold text-body">
          {tag}
        </span>
      </span>
    </label>
  );
}
