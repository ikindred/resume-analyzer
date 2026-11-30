/** Client-side checks for the resume dropzone, so a bad file is refused before the upload. Pure. */
import { getResumeFileKind } from "@/lib/resumeFileFormats";

export interface UploadLimits {
  maxFiles: number;
  maxBytes: number;
}

export interface MergeResult {
  files: File[];
  /** One readable line per refused file (or per refused batch). */
  problems: string[];
}

const BYTES_PER_MB = 1024 * 1024;

export function formatFileSize(bytes: number): string {
  if (bytes >= BYTES_PER_MB) return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const sameFile = (a: File, b: File): boolean =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

export function mergeFiles(
  current: ReadonlyArray<File>,
  incoming: ReadonlyArray<File>,
  limits: UploadLimits,
): MergeResult {
  const files = [...current];
  const problems: string[] = [];
  let overLimit = 0;

  incoming.forEach((file) => {
    if (!getResumeFileKind(file)) {
      problems.push(
        file.name.toLowerCase().endsWith(".doc")
          ? `"${file.name}" is a legacy .doc file. Save it as .docx or PDF first.`
          : `"${file.name}" is not a PDF or .docx file.`,
      );
    } else if (file.size === 0) {
      problems.push(`"${file.name}" is empty.`);
    } else if (file.size > limits.maxBytes) {
      problems.push(`"${file.name}" is larger than ${formatFileSize(limits.maxBytes)}.`);
    } else if (files.some((f) => sameFile(f, file))) {
      problems.push(`"${file.name}" is already in the list.`);
    } else if (files.length >= limits.maxFiles) {
      overLimit += 1;
    } else {
      files.push(file);
    }
  });

  if (overLimit > 0) {
    problems.push(`${overLimit} file${overLimit === 1 ? "" : "s"} not added: the limit is ${limits.maxFiles} per run.`);
  }
  return { files, problems };
}

export function removeFile(files: ReadonlyArray<File>, target: File): File[] {
  return files.filter((f) => f !== target);
}
