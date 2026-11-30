/**
 * Browser helper: poll `GET /api/runs/:id` until the screening run finishes. The run itself is
 * started by `POST /api/runs`; this only watches it.
 */
export interface RunProgressFile {
  fileName: string;
  status: "queued" | "done" | "failed";
}

export interface RunProgress {
  status: string;
  total: number;
  completed: number;
  failed: number;
  error: string | null;
  files: RunProgressFile[];
}

export interface PollRunOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  /** Give up after this long (the run itself keeps going on the server). */
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

export const isRunFinished = (status: string): boolean => status === "done" || status === "failed";

const FILE_STATUSES: ReadonlySet<string> = new Set(["queued", "done", "failed"]);

/** Keeps only well-formed file rows from the run response. */
function readFiles(value: unknown): RunProgressFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    const file = entry as { fileName?: unknown; status?: unknown } | null;
    if (typeof file?.fileName !== "string" || typeof file.status !== "string" || !FILE_STATUSES.has(file.status)) {
      return [];
    }
    return [{ fileName: file.fileName, status: file.status as RunProgressFile["status"] }];
  });
}

async function readProgress(res: Response): Promise<RunProgress> {
  const data = (await res.json().catch(() => ({}))) as Partial<RunProgress> & { error?: unknown };
  if (!res.ok) {
    throw new Error(typeof data.error === "string" ? data.error : "Could not read screening progress.");
  }
  return {
    status: String(data.status ?? "queued"),
    total: Number(data.total ?? 0),
    completed: Number(data.completed ?? 0),
    failed: Number(data.failed ?? 0),
    error: typeof data.error === "string" ? data.error : null,
    files: readFiles(data.files),
  };
}

/** Resolves with the final progress; rejects on a failed read, on abort, or on timeout. */
export async function pollRun(
  runId: string,
  onProgress: (progress: RunProgress) => void,
  options: PollRunOptions = {},
): Promise<RunProgress> {
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  for (;;) {
    if (options.signal?.aborted) throw new Error("Stopped watching the screening run.");
    const progress = await readProgress(
      await doFetch(`/api/runs/${runId}`, { cache: "no-store", signal: options.signal }),
    );
    onProgress(progress);
    if (isRunFinished(progress.status)) return progress;
    if (Date.now() > deadline) {
      throw new Error("Screening is taking longer than expected. It keeps running in the background.");
    }
    await sleep(intervalMs);
  }
}
