/** Which pipeline moves a recruiter can make from each status (candidate page buttons). */
import type { ApplicationStatus } from "@/lib/schemas/applications";

export interface PipelineAction {
  label: string;
  next: ApplicationStatus;
  /** The one forward step; rendered as the primary button. */
  primary: boolean;
  /** Rejecting is destructive-looking and uses the danger style. */
  danger: boolean;
}

const REJECT: PipelineAction = { label: "Reject", next: "rejected", primary: false, danger: true };

const forward = (label: string, next: ApplicationStatus): PipelineAction => ({
  label,
  next,
  primary: true,
  danger: false,
});

export function pipelineActions(status: string): PipelineAction[] {
  switch (status) {
    case "screened":
      return [REJECT, forward("Shortlist", "shortlisted")];
    case "shortlisted":
      return [REJECT, forward("Move to interview", "interview")];
    case "interview":
      return [REJECT, forward("Move to offer", "offer")];
    case "offer":
      return [REJECT];
    case "rejected":
      return [forward("Reopen", "screened")];
    default:
      return [];
  }
}
