/**
 * Browser helper for the background screening flow: POST the upload, poll the run until it
 * finishes, then read the ranked shortlist. Used by the home page through the /api/analyze and
 * /api/rank shims; Phase 5 replaces it with the new screens.
 */
import type { RankedCandidate } from "@/lib/rankResult";
import {
  toRankedCandidate,
  type LegacyItem,
  type LegacyRequirement,
} from "@/lib/screening/legacyView";

export interface RunProgress {
  status: string;
  total: number;
  completed: number;
  failed: number;
}

export interface RunResult {
  candidates: RankedCandidate[];
  failed: Array<{ fileName: string; error?: string }>;
}

export interface AwaitRunOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  /** Give up polling after this long (the run itself keeps going on the server). */
  timeoutMs?: number;
}

const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

interface StartResponse {
  runId: string;
  jobId: string;
  rejected?: Array<{ fileName: string; error: string }>;
}

interface RunResponse extends RunProgress {
  error: string | null;
  files: Array<{ fileName: string; status: string; error: string | null }>;
}

interface ShortlistResponse {
  requirements: LegacyRequirement[];
  items: LegacyItem[];
}

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: unknown };
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : fallback);
  return data;
}

export async function startAndAwaitRun(
  url: string,
  formData: FormData,
  onProgress: (progress: RunProgress) => void,
  options: AwaitRunOptions = {},
): Promise<RunResult> {
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const started = await readJson<StartResponse>(
    await doFetch(url, { method: "POST", body: formData }),
    "Screening failed. Please try again.",
  );

  const deadline = Date.now() + timeoutMs;
  let run: RunResponse;
  for (;;) {
    run = await readJson<RunResponse>(
      await doFetch(`/api/runs/${started.runId}`, { cache: "no-store" }),
      "Could not read screening progress.",
    );
    onProgress({ status: run.status, total: run.total, completed: run.completed, failed: run.failed });
    if (run.status === "done" || run.status === "failed") break;
    if (Date.now() > deadline) {
      throw new Error("Screening is taking longer than expected. It keeps running in the background.");
    }
    await sleep(intervalMs);
  }

  const failedFiles = [
    ...(started.rejected ?? []),
    ...run.files
      .filter((f) => f.status === "failed")
      .map((f) => ({ fileName: f.fileName, error: f.error ?? undefined })),
  ];
  if (run.status === "failed") {
    throw new Error(failedFiles[0]?.error ?? run.error ?? "Screening failed for every file.");
  }

  const shortlist = await readJson<ShortlistResponse>(
    await doFetch(`/api/jobs/${started.jobId}/shortlist?runId=${started.runId}&detail=1`, {
      cache: "no-store",
    }),
    "Could not load the screening result.",
  );
  return {
    candidates: shortlist.items.map((item) => toRankedCandidate(item, shortlist.requirements)),
    failed: failedFiles,
  };
}
