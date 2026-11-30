import type { ResumeAnalysis } from "@/lib/analyzeResume";
import type { HrCriteria } from "@/lib/hrCriteria";

/** Outcome of storing an uploaded resume as an applicant record (Phase 2). */
export type RecordInfo =
  | { persisted: true; candidateId: string; resumeId: string; deduped: boolean }
  | { persisted: false; error: string };

export type RankedCandidate = {
  rank: number;
  fileName: string;
  rankScore: number;
  analysis: ResumeAnalysis;
  record?: RecordInfo;
};

export type RankApiResponse = {
  criteria: HrCriteria;
  candidates: RankedCandidate[];
  failed: Array<{ fileName: string; error?: string }>;
};
