import { Chip } from "@/components/ui";
import { kindLabel, kindTone } from "@/lib/ui/tones";

interface RequirementChipsProps {
  requirements: ReadonlyArray<{ id: string; kind: string; label: string; weight: number }>;
}

/** "Must · React ×3". The weight is spoken as text, not only drawn as a multiplier. */
export function RequirementChips({ requirements }: RequirementChipsProps) {
  if (requirements.length === 0) {
    return <p className="mt-3 text-sm text-muted">This job has no requirements yet.</p>;
  }
  return (
    <ul className="m-0 mt-3 flex list-none flex-wrap gap-2 p-0">
      {requirements.map((r) => (
        <li key={r.id}>
          <Chip tone={kindTone(r.kind)}>
            {kindLabel(r.kind)} · {r.label}{" "}
            <b aria-hidden="true" className="font-bold">
              ×{r.weight}
            </b>
            <span className="sr-only">, weight {r.weight}</span>
          </Chip>
        </li>
      ))}
    </ul>
  );
}
