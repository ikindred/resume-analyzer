import { z } from "zod";
import { isSubstantiveResumeLine } from "@/lib/analyzeResume";
import type {
  CertificateEntry,
  CriteriaRatingValue,
  ExperienceEntry,
  JobResponsibilityBlock,
  ResumeBodyFacts,
  ResumeScreening,
  SkillsSection,
  StandaloneProjectEntry,
} from "@/lib/analyzeResume";

/**
 * Wire schemas are what the model is asked to produce. Every field is required
 * (empty = "" / []) because OpenAI strict structured output forbids optional keys.
 * Cleanup (trim, drop placeholder lines, flatten) is done afterwards by
 * `normalizeResumeBody`, since zod transforms do not survive JSON-schema generation.
 */
const stringArray = z.array(z.string());

export const resumeBodyWire = z.object({
  candidateName: z.string(),
  contactInfo: z.object({
    email: z.string(),
    phone: z.string(),
    location: z.string(),
  }),
  summary: z.string(),
  skills: stringArray,
  skillsSections: z.array(z.object({ title: z.string(), items: stringArray })),
  standaloneProjects: z.array(
    z.object({
      title: z.string(),
      duration: z.string(),
      companyOrContext: z.string(),
      bullets: stringArray,
    }),
  ),
  experience: z.array(
    z.object({
      title: z.string(),
      company: z.string(),
      duration: z.string(),
      location: z.string(),
      jobResponsibilities: stringArray,
      jobResponsibilityBlocks: z.array(z.object({ subtitle: z.string(), items: stringArray })),
      specialistLead: z.string(),
      projectsInclude: stringArray,
    }),
  ),
  education: z.array(z.object({ degree: z.string(), school: z.string(), year: z.string() })),
  certificates: z.array(
    z.object({
      name: z.string(),
      datedItems: z.array(z.object({ period: z.string(), items: stringArray })),
    }),
  ),
  trainings: stringArray,
});

export type ResumeBodyWire = z.infer<typeof resumeBodyWire>;

export const resumeScreeningWire = z.object({
  criteriaRatings: z.array(
    z.object({
      criterion: z.string(),
      rating: z.number().int().min(1).max(5),
      evidence: z.string(),
    }),
  ),
  goodThings: stringArray,
  badThings: stringArray,
  assessment: z.object({
    strengths: z.string(),
    concerns: z.string(),
    fitScore: z.number().int().min(1).max(10),
    justification: z.string(),
  }),
  recommendation: z.enum(["Strong Candidate", "Consider for Interview", "Not a Match"]),
});

export type ResumeScreeningWire = z.infer<typeof resumeScreeningWire>;

const NO_RESPONSIBILITIES_SENTINEL = "NO_RESPONSIBILITIES_FOUND";

function trimmed(items: string[]): string[] {
  return items.map((s) => s.trim()).filter(Boolean);
}

function orUndefined(value: string): string | undefined {
  const t = value.trim();
  return t ? t : undefined;
}

function normalizeSkillsSections(wire: ResumeBodyWire["skillsSections"]): SkillsSection[] | undefined {
  const out: SkillsSection[] = [];
  for (const section of wire) {
    const title = section.title.trim();
    const items = section.items.map((s) => s.trim()).filter(isSubstantiveResumeLine);
    if (title && items.length > 0) out.push({ title, items });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeBlocks(
  wire: ResumeBodyWire["experience"][number]["jobResponsibilityBlocks"],
): JobResponsibilityBlock[] | undefined {
  const out: JobResponsibilityBlock[] = [];
  for (const block of wire) {
    const items = trimmed(block.items);
    if (items.length > 0) out.push({ subtitle: block.subtitle.trim(), items });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeExperience(wire: ResumeBodyWire["experience"][number]): ExperienceEntry {
  const blocks = normalizeBlocks(wire.jobResponsibilityBlocks);
  const specialistLead = orUndefined(wire.specialistLead);
  const entry: ExperienceEntry = {
    title: wire.title,
    company: wire.company,
    duration: wire.duration,
    location: orUndefined(wire.location),
    jobResponsibilities: blocks ? blocks.flatMap((b) => b.items) : trimmed(wire.jobResponsibilities),
    specialistLead: specialistLead === NO_RESPONSIBILITIES_SENTINEL ? undefined : specialistLead,
    projectsInclude: trimmed(wire.projectsInclude),
  };
  if (blocks) entry.jobResponsibilityBlocks = blocks;
  return entry;
}

function normalizeCertificates(wire: ResumeBodyWire["certificates"]): CertificateEntry[] {
  const out: CertificateEntry[] = [];
  for (const cert of wire) {
    const name = cert.name.trim();
    if (!name) continue;
    const datedItems = cert.datedItems
      .map((g) => ({ period: g.period.trim(), items: trimmed(g.items) }))
      .filter((g) => g.period || g.items.length > 0);
    out.push(datedItems.length > 0 ? { name, datedItems } : { name });
  }
  return out;
}

function normalizeProjects(wire: ResumeBodyWire["standaloneProjects"]): StandaloneProjectEntry[] | undefined {
  const out: StandaloneProjectEntry[] = [];
  for (const project of wire) {
    const title = project.title.trim();
    if (!title) continue;
    out.push({
      title,
      duration: orUndefined(project.duration),
      companyOrContext: orUndefined(project.companyOrContext),
      bullets: trimmed(project.bullets),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** Wire output → the `ResumeBodyFacts` shape the UI, PDF and DB already use. */
export function normalizeResumeBody(wire: ResumeBodyWire): ResumeBodyFacts {
  const skillsSections = normalizeSkillsSections(wire.skillsSections);
  const skills = skillsSections
    ? skillsSections.flatMap((s) => s.items)
    : wire.skills.map((s) => s.trim()).filter(isSubstantiveResumeLine);

  return {
    candidateName: wire.candidateName,
    contactInfo: { ...wire.contactInfo },
    summary: wire.summary,
    skills,
    skillsSections,
    standaloneProjects: normalizeProjects(wire.standaloneProjects),
    experience: wire.experience.map(normalizeExperience),
    education: wire.education.map((e) => ({ ...e })),
    certificates: normalizeCertificates(wire.certificates),
    trainings: wire.trainings,
  };
}

export function toResumeScreening(wire: ResumeScreeningWire): ResumeScreening {
  return {
    criteriaRatings: wire.criteriaRatings.map((r) => ({
      criterion: r.criterion,
      rating: r.rating as CriteriaRatingValue,
      evidence: r.evidence,
    })),
    goodThings: wire.goodThings,
    badThings: wire.badThings,
    assessment: { ...wire.assessment },
    recommendation: wire.recommendation,
  };
}
