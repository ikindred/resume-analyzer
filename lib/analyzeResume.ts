export type Recommendation =
  | "Strong Candidate"
  | "Consider for Interview"
  | "Not a Match";

export type CriteriaRatingValue = 1 | 2 | 3 | 4 | 5;

export interface CriteriaRating {
  criterion: string;
  rating: CriteriaRatingValue;
  evidence: string;
}

/** Labeled skill blocks (e.g. FUNCTIONAL SKILLS vs TECHNICAL SKILLS) preserved verbatim from the resume. */
export interface SkillsSection {
  title: string;
  items: string[];
}

/** One date/month heading on the resume with exam or module lines beneath it (e.g. SAP certs). */
export interface CertificateDatedGroup {
  period: string;
  items: string[];
}

/** Vendor/professional certifications; not academic degrees or school programs. */
export interface CertificateEntry {
  name: string;
  datedItems?: CertificateDatedGroup[];
}

/** Subsection under one role: optional title (empty = bullets before first titled group) + duty lines. */
export interface JobResponsibilityBlock {
  /** Verbatim subsection heading, or "" for lead-in bullets before the first titled group */
  subtitle: string;
  items: string[];
}

/** Top-level PROJECTS section entry (not tied to one employer). */
export interface StandaloneProjectEntry {
  title: string;
  duration?: string;
  companyOrContext?: string;
  bullets: string[];
}

export interface ExperienceEntry {
  title: string;
  company: string;
  duration: string;
  /** Office or site line when printed under the role */
  location?: string;
  /** Bullets under “Job Responsibilities” or general role duties when not split further */
  jobResponsibilities: string[];
  /**
   * When the resume groups duties under inline subsection titles (e.g. Health, Safety, and Environment),
   * preserve structure here. If present, jobResponsibilities is normalized to the concatenation of all items.
   */
  jobResponsibilityBlocks?: JobResponsibilityBlock[];
  /** Verbatim block under headings like Specialist / Digital Services Lead */
  specialistLead?: string;
  /** Bullets under “Projects include” (or similar) */
  projectsInclude?: string[];
  /**
   * Legacy analyses only — server output uses jobResponsibilities.
   * Kept so older saved JSON still renders.
   */
  highlights?: string[];
}

export interface ResumeAnalysis {
  candidateName: string;
  contactInfo: {
    email: string;
    phone: string;
    location: string;
  };
  /** Profile / summary / objective from the resume (paragraphs and/or bullet lines). Contact is omitted in API responses. */
  summary: string;
  skills: string[];
  /** When the resume splits skills into sections, preserve each block; optional. */
  skillsSections?: SkillsSection[];
  /** Major PROJECTS / Key Projects section outside employment; not per-job projectsInclude. */
  standaloneProjects?: StandaloneProjectEntry[];
  experience: ExperienceEntry[];
  education: Array<{
    degree: string;
    school: string;
    year: string;
  }>;
  /** Vendor/professional certifications (SAP, AWS, etc.), not degrees. */
  certificates: CertificateEntry[];
  /** Formal trainings listed on the resume (use [] if none). */
  trainings: string[];
  /** Per-criterion ratings vs HR criteria (and inferred checks like gaps/tenure when HR asked). */
  criteriaRatings: CriteriaRating[];
  /** Positive signals vs role and HR criteria. */
  goodThings: string[];
  /** Risks, gaps, or mismatches vs HR criteria. */
  badThings: string[];
  assessment: {
    strengths: string;
    concerns: string;
    fitScore: number;
    justification: string;
  };
  recommendation: Recommendation;
}

/** Drop placeholder-only bullets (e.g. "—", "·") while keeping real resume lines. */
export function isSubstantiveResumeLine(raw: string): boolean {
  const s = raw
    .replace(
      /^[\s\u2022\u25CF\u25CB\u2713\u2714\u25CB\u25CF\u00B7\u2022\u2219\-\*]+/,
      "",
    )
    .trim();
  if (!s) return false;
  if (/^[\u2013\u2014\u2212\-\u00B7\u22C5\u2026._]+$/.test(s)) return false;
  return true;
}

function isString(v: unknown): v is string {
  return typeof v === "string";
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isString);
}

export type ResumeBodyFacts = Pick<
  ResumeAnalysis,
  | "candidateName"
  | "contactInfo"
  | "summary"
  | "skills"
  | "skillsSections"
  | "standaloneProjects"
  | "experience"
  | "education"
  | "certificates"
  | "trainings"
>;

export type ResumeScreening = Pick<
  ResumeAnalysis,
  | "criteriaRatings"
  | "goodThings"
  | "badThings"
  | "assessment"
  | "recommendation"
>;

function parseCertificateArray(arr: unknown): CertificateEntry[] {
  if (!Array.isArray(arr)) {
    throw new Error("Missing or invalid certificates");
  }
  const out: CertificateEntry[] = [];
  for (let i = 0; i < arr.length; i++) {
    const raw = arr[i];
    if (typeof raw === "string") {
      const name = raw.trim();
      if (name) out.push({ name });
      continue;
    }
    if (typeof raw !== "object" || raw === null) {
      throw new Error(`Invalid certificates[${i}]`);
    }
    const o = raw as Record<string, unknown>;
    if (!isString(o.name)) {
      throw new Error(`Invalid certificates[${i}].name`);
    }
    const name = o.name.trim();
    if (!name) continue;

    let datedItems: CertificateDatedGroup[] | undefined;
    const datedRaw = o.datedItems;
    if (datedRaw !== undefined && datedRaw !== null) {
      if (!Array.isArray(datedRaw)) {
        throw new Error(`Invalid certificates[${i}].datedItems`);
      }
      const groups: CertificateDatedGroup[] = [];
      for (let j = 0; j < datedRaw.length; j++) {
        const g = datedRaw[j];
        if (typeof g !== "object" || g === null) {
          throw new Error(`Invalid certificates[${i}].datedItems[${j}]`);
        }
        const gr = g as Record<string, unknown>;
        if (!isString(gr.period) || !isStringArray(gr.items)) {
          throw new Error(
            `Invalid certificates[${i}].datedItems[${j}] fields`,
          );
        }
        const items = gr.items.map((s) => s.trim()).filter(Boolean);
        const period = gr.period.trim();
        if (period || items.length > 0) {
          groups.push({ period, items });
        }
      }
      if (groups.length > 0) datedItems = groups;
    }

    out.push(datedItems?.length ? { name, datedItems } : { name });
  }
  return out;
}

/**
 * Best-effort parse for client-side PDF/UI when analysis JSON is older or partially shaped.
 */
export function safeCertificateArray(arr: unknown): CertificateEntry[] {
  try {
    return parseCertificateArray(arr);
  } catch {
    return [];
  }
}

/** Responsibility bullets: current field or legacy highlights from saved analyses. */
export function effectiveJobResponsibilities(job: ExperienceEntry): string[] {
  const from = job.jobResponsibilities?.filter((s) => s.trim()) ?? [];
  if (from.length > 0) return from;
  return job.highlights?.filter((s) => s.trim()) ?? [];
}

export type JobResponsibilityRenderModel =
  | { mode: "flat"; items: string[] }
  | { mode: "blocks"; blocks: JobResponsibilityBlock[] };

/** Prefer structured blocks when present; otherwise flat bullets for PDF/UI. */
export function getJobResponsibilityRenderModel(
  job: ExperienceEntry,
): JobResponsibilityRenderModel {
  const blocks = job.jobResponsibilityBlocks?.filter(
    (b) => (b.items?.filter((s) => s.trim()).length ?? 0) > 0,
  );
  if (blocks && blocks.length > 0) {
    return { mode: "blocks", blocks };
  }
  return { mode: "flat", items: effectiveJobResponsibilities(job) };
}
