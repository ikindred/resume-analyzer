"use client";

import { useRef, useState } from "react";
import { Button, Chip, Input, Notice, Select, WeightStepper } from "@/components/ui";
import type { RequirementKind } from "@/lib/rag/requirements";
import {
  ADDABLE_KINDS,
  addRow,
  removeRow,
  setWeight,
  type RequirementRow,
} from "@/lib/screening/requirementRows";
import { kindLabel, kindTone } from "@/lib/ui/tones";

interface RequirementsEditorProps {
  rows: RequirementRow[];
  onRowsChange: (rows: RequirementRow[]) => void;
  /** Criteria of a job that already has candidates are read-only. */
  locked: boolean;
}

export function RequirementsEditor({ rows, onRowsChange, locked }: RequirementsEditorProps) {
  const nextKey = useRef(0);
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<RequirementKind>("must");
  const [error, setError] = useState<string | null>(null);

  function add() {
    nextKey.current += 1;
    const result = addRow(rows, { key: `added-${nextKey.current}`, kind, label });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    setLabel("");
    onRowsChange(result.rows);
  }

  return (
    <div>
      {rows.length === 0 ? (
        <p className="px-5 pb-4 text-sm text-muted">
          No requirements yet. Extract them from the job description or add them below.
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex flex-wrap items-center gap-3 border-t border-divider px-5 py-2.5"
            >
              <span className="min-w-[200px] flex-1 text-sm font-semibold text-fg">{row.label}</span>
              <Chip tone={kindTone(row.kind)} className="px-2.5 py-1 text-xs font-bold">
                {kindLabel(row.kind)}
              </Chip>
              <WeightStepper
                label={row.label}
                value={row.weight}
                disabled={locked}
                onChange={(weight) => onRowsChange(setWeight(rows, row.key, weight))}
              />
              {locked ? null : (
                <button
                  type="button"
                  aria-label={`Remove ${row.label}`}
                  onClick={() => onRowsChange(removeRow(rows, row.key))}
                  className="inline-flex h-11 items-center rounded-lg px-3 text-[13px] font-semibold text-danger-text hover:bg-danger-soft"
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {locked ? null : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
          className="flex flex-wrap items-end gap-2.5 border-t border-divider px-5 py-3.5"
        >
          <div className="min-w-[200px] flex-1">
            <label htmlFor="new-requirement" className="sr-only">Requirement</label>
            <Input
              id="new-requirement"
              value={label}
              placeholder="Add a requirement, e.g. PostgreSQL"
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="new-requirement-kind" className="sr-only">Requirement type</label>
            <Select
              id="new-requirement-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as RequirementKind)}
            >
              {ADDABLE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {kindLabel(k)}
                </option>
              ))}
            </Select>
          </div>
          <Button type="submit">+ Add requirement</Button>
        </form>
      )}

      {error ? (
        <div className="px-5 pb-3">
          <Notice tone="danger" role="alert">{error}</Notice>
        </div>
      ) : null}

      <Notice tone="gate" className="rounded-none">
        Age can&apos;t be a criterion (RA 10911), and the extractor drops sex, civil status and other protected traits. Must-haves rated 2 or lower gate the candidate.
      </Notice>
    </div>
  );
}
