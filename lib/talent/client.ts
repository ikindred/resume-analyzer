/**
 * Browser client for the talent pool: search (`POST /api/talent-pool/search`) and "Add to job &
 * screen" (`POST /api/talent-pool/add`). The shapes match `lib/schemas/talent.ts`.
 */
export interface TalentSearchFilters {
  skills?: string[];
  minYears?: number;
  excludeRejected?: boolean;
  screenedWithinMonths?: number;
}

export interface TalentSearchRequest {
  query: string;
  jobId?: string;
  filters?: TalentSearchFilters;
}

export interface TalentSearchHit {
  candidateId: string;
  fullName: string;
  title: string;
  totalYears: number | null;
  /** 0-100. A retrieval score (query or must-have similarity), not a screening score. */
  matchScore: number;
  skills: string[];
  lastScreenedAt: string | null;
  snippet: { tag: string; text: string } | null;
  applicationId: string | null;
  jobId: string | null;
  /** Only when matching against a job: must-have requirements covered by this resume. */
  mustMet?: { met: number; total: number };
  /**
   * Set when the candidate was already screened for the matched job: `matchScore` is then the real
   * screening score (the job report's), not a similarity, and `mustMet` counts rated must-haves.
   */
  screened?: { recommendation: "highly_recommended" | "for_interview" | "not_for_interview" };
}

export class TalentSearchUnavailableError extends Error {
  constructor() {
    super("Talent pool search is not available.");
    this.name = "TalentSearchUnavailableError";
  }
}

const UNAVAILABLE_STATUSES = [404, 405, 501];

interface ErrorBody {
  error?: unknown;
}

const messageFrom = (data: ErrorBody, fallback: string): string =>
  typeof data.error === "string" ? data.error : fallback;

export async function searchTalentPool(
  request: TalentSearchRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<TalentSearchHit[]> {
  const res = await fetchImpl("/api/talent-pool/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (UNAVAILABLE_STATUSES.indexOf(res.status) !== -1) throw new TalentSearchUnavailableError();

  const data = (await res.json().catch(() => ({}))) as { items?: TalentSearchHit[] } & ErrorBody;
  if (!res.ok) throw new Error(messageFrom(data, "Talent pool search failed."));
  return data.items ?? [];
}

export interface AddToJobResult {
  runId: string;
  jobId: string;
  total: number;
  skipped: Array<{ candidateId: string; reason: string }>;
}

const SKIP_REASON_TEXT: Record<string, string> = {
  not_found: "The applicant record was not found.",
  expired: "The applicant's retention period has ended.",
  not_indexed: "The applicant's resume is not indexed yet.",
  already_on_job: "The applicant has already been screened for this job.",
};

export async function addPoolToJob(
  request: { jobId: string; candidateIds: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<AddToJobResult> {
  const res = await fetchImpl("/api/talent-pool/add", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<AddToJobResult> & ErrorBody;
  if (!res.ok || !data.runId || !data.jobId) {
    const reason = data.skipped?.[0]?.reason;
    const detail = reason && SKIP_REASON_TEXT[reason] ? ` ${SKIP_REASON_TEXT[reason]}` : "";
    throw new Error(`${messageFrom(data, "Could not add the candidate to the job.")}${detail}`);
  }
  return { runId: data.runId, jobId: data.jobId, total: data.total ?? 0, skipped: data.skipped ?? [] };
}
