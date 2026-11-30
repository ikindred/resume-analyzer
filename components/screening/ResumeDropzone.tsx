"use client";

import { useRef, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { formatFileSize, mergeFiles, removeFile, type UploadLimits } from "@/lib/screening/uploadFiles";
import { cx } from "@/lib/ui/cx";

interface ResumeDropzoneProps {
  files: File[];
  onFilesChange: (files: File[]) => void;
  limits: UploadLimits;
  disabled?: boolean;
}

export function ResumeDropzone({ files, onFilesChange, limits, disabled }: ResumeDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  function add(incoming: File[]) {
    const merged = mergeFiles(files, incoming, limits);
    setProblems(merged.problems);
    onFilesChange(merged.files);
  }

  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!disabled) add(Array.from(e.dataTransfer.files));
        }}
        className={cx(
          "rounded-xl border-2 border-dashed p-6 text-center",
          dragging ? "border-accent-text bg-accent-soft" : "border-line-strong bg-ground",
        )}
      >
        <div className="text-sm font-semibold text-fg">Drop PDF or .docx files</div>
        <div className="mt-1 text-[13px] text-muted">
          Up to {limits.maxFiles} per run · {formatFileSize(limits.maxBytes)} each · scanned PDFs go through OCR · duplicates are skipped by file hash
        </div>
        <div className="mt-3">
          <Button disabled={disabled} onClick={() => inputRef.current?.click()}>
            Browse files
          </Button>
        </div>
        {/* The Browse button is the keyboard control; this input only opens the system picker. */}
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>

      {problems.length > 0 ? (
        <Notice tone="gate" role="alert" className="mt-3">
          <ul className="m-0 list-disc pl-5">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Notice>
      ) : null}

      {files.length > 0 ? (
        <ul className="m-0 mt-3 list-none divide-y divide-divider rounded-control border border-line p-0">
          {files.map((file) => (
            <li key={`${file.name}-${file.size}-${file.lastModified}`} className="flex items-center justify-between gap-3 px-3.5">
              <span className="min-w-0 truncate py-2 text-sm text-fg">
                {file.name} <span className="text-xs text-muted">({formatFileSize(file.size)})</span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                disabled={disabled}
                onClick={() => onFilesChange(removeFile(files, file))}
                className="inline-flex h-11 shrink-0 items-center rounded-lg px-3 text-[13px] font-semibold text-danger-text hover:bg-danger-soft disabled:cursor-not-allowed disabled:opacity-50"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
