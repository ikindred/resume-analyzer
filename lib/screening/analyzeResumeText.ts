import { resolveCandidateName } from "@/lib/candidateNameResolution";
import type { HrCriteria } from "@/lib/hrCriteria";
import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import type {
  ResumeAnalysis,
  ResumeBodyFacts,
  ResumeScreening,
} from "@/lib/analyzeResume";
import { resolveSelection } from "@/lib/llm/selection";
import { invokeStructured } from "@/lib/llm/structured";
import {
  normalizeResumeBody,
  resumeBodyWire,
  resumeScreeningWire,
  toResumeScreening,
} from "@/lib/schemas/resume";

/** Cap extracted resume text before sending to the model (token safety). */
const MAX_RESUME_CHARS = 50_000;
const EXTRACT_MAX_TOKENS = 8000;
const SCREENING_MAX_TOKENS = 3500;

/**
 * Smoke test (Shermaine Toreja-style resume): a correct extraction should include:
 * - skillsSections[] has exactly two entries: "FUNCTIONAL SKILLS" and "TECHNICAL SKILLS" (the latter
 *   may be recovered from a PDF section mislabeled "Career Objective" per Rule 1 in the prompt).
 * - TECHNICAL SKILLS items[] lists every SAP/integration-related line verbatim (CIG, BTP-CPI, PI/PO,
 *   LSMW, MuleSoft, Salesforce, Ariba API, etc.) with no omitted block.
 * - experience[0] is Accenture (most recent first), experience[1] is the TCSC internship.
 * - experience[0].jobResponsibilities is [] and specialistLead is "NO_RESPONSIBILITIES_FOUND" when
 *   that role has no duty bullets under any responsibility heading.
 * - certificates[] has one main entry for "SAP CERTIFIED ASSOCIATE - Implementation Consultant" (or
 *   the resume's exact title line) with datedItems including August 2024 and August 2025.
 * - summary is "" when there is no true profile/objective paragraph—only a headline/tagline under the
 *   name is not summary prose; per Rule 1, mislabeled technical skill blocks never go in summary.
 */
function buildExtractionSystemPrompt(): string {
  return `You are a precise document transcriber for resumes. Your ONLY job is to copy structured data OUT of the resume text into JSON. You are NOT a writer—do not paraphrase, summarize, translate, "improve", normalize names, fix spelling, or infer facts that are not written in the resume.

The key names and types are fixed by the output schema; the rules below say what goes in each field.

Hard rules (zero data loss — follow strictly):

RULE 1 — Mislabeled section detection: The source PDF may show a section titled "Career Objective" or "CAREER OBJECTIVE" whose body is actually a flat list of technical skills (tools, platforms, software, methods)—not career-goal prose. Detection heuristic: if the section body contains 3 or more lines that reference software product names, platforms, integrations, or technical tool names (e.g. SAP, Ariba, JIRA, ServiceNow, Postman, SoapUI, MuleSoft, Power BI, S/4HANA, BTP, CIG, LSMW, PI/PO), treat the entire section as a skills block, NOT as a career objective. When this applies: (a) map it to skillsSections with title exactly "TECHNICAL SKILLS" (corrected heading), (b) put every substantive line from that section into items[] verbatim in reading order, (c) set summary to "" if no true profile or objective paragraph exists elsewhere on the resume, (d) never place those technical skill lines in summary.

RULE 2 — Multi-section skills capture: When the resume has more than one labeled skills block (e.g. both FUNCTIONAL SKILLS and TECHNICAL SKILLS, or one correctly labeled block plus one classified under RULE 1), BOTH sections MUST appear in skillsSections[] as separate objects in document reading order. Never collapse, merge, or drop an entire block—losing a whole skills section is a critical extraction failure. The flat skills[] array MUST equal the concatenation of all skillsSections[].items in that same order.

RULE 4 — Verbatim copy, never paraphrase: Every entry in skills[], every skillsSections[].items[] line, every jobResponsibilities[] line, every jobResponsibilityBlocks[].items[] line, projectsInclude[], standaloneProjects[].bullets[], education strings, and certificate lines must be copied character-for-character from the resume (same words, punctuation, and spacing as printed—only JSON string escaping may differ). Do not summarize, merge, split, reword, tighten, or "clean up" any line. If a bullet is 80 words long in the source, it must be 80 words in the output.

Transcription rules (critical):
- Ignore email subjects and watermarks. Use ONLY the resume text provided in the user message.
- candidateName: Copy the person's full name EXACTLY as it appears in the resume's primary heading (usually the largest name at the top). Include every printed given name, middle name, maternal/paternal surname, and particle—never shorten to only first and last when the resume shows more (e.g. if the heading is "SHERMAINE NARIO TOREJA", output all three name parts, not "Shermaine Toreja"). Preserve character order, capitalization, spacing, and punctuation exactly as printed (e.g. if the resume shows "TOREJAS HERMAINE", output that exact string). Do NOT reorder name parts, do NOT switch to Western given-name-first order. Do not simplify or "normalize" the name for readability: stronger models must still copy every name token visible in the heading, including middle names and double surnames—never collapse them to a shorter Western-style name.
- candidateName must be a person's name (often 2–6 words when middle names or multiple surnames appear). NEVER put a job title, certification headline, or role descriptor here (e.g. lines like "SAP Certified Associate", "Implementation Consultant", "Business Analyst" belong in experience or certificates, not candidateName).
- If the name is not present in the extracted text (common when the header is a graphic/image in the PDF so only body text was extracted), use "" for candidateName and do NOT fill it with the first headline line if that line is clearly a role or certification.
- contactInfo: Copy emails, phone numbers, and address/location lines verbatim into the three fields (needed for validation). Use "" if a field is missing.
- summary: Professional profile / overview from sections titled or clearly acting as Professional Summary, Profile, About, Career Overview, or Executive Summary—OR a genuine Career Objective that reads as prose about goals and fit (not a tool list). Copy verbatim whether written as paragraphs OR as bullet/checkmark lines (many templates use bullets). Separate lines with a single newline. You may also include short opening positioning bullets that sit after the header/contact block and before the first employment entry when they are clearly about the candidate and are NOT printed under any skills heading in the source. If a section is titled Career Objective / CAREER OBJECTIVE but matches RULE 1 (tool list), it is NOT summary—map it to skillsSections as TECHNICAL SKILLS and keep summary "" when no separate profile prose exists. Use "" only when the resume truly has no such profile block.
- summary must NOT contain: email, phone, street/mailing address, or messenger handles; any line that is printed under a skills heading (TECHNICAL SKILLS, FUNCTIONAL SKILLS, SOFT SKILLS, CORE COMPETENCIES, EXPERTISE, KEY SKILLS, TOOLS, IT SKILLS, INTERPERSONAL SKILLS, LANGUAGES, etc.)—those lines belong ONLY in skills/skillsSections under that heading.
- skills: One flat list in document order: every substantive line from all skills-related areas (hard skills, soft skills, tools, methods, competency bullets). Copy each line in full verbatim (RULE 4)—do not shorten or merge bullets. Omit placeholder-only lines (a bullet that is only an em dash, hyphen, or dot). When labeled blocks exist on the resume, skills MUST equal the concatenation of skillsSections[].items in reading order.
- skillsSections: Whenever the resume has distinct skill blocks with their own headings, create one object per block. Copy each printed heading EXACTLY (e.g. FUNCTIONAL SKILLS, SOFT SKILLS) except when RULE 1 requires the corrected title "TECHNICAL SKILLS". Put every substantive line under that heading into items in visual reading order. If both TECHNICAL SKILLS and FUNCTIONAL SKILLS (or similar) appear—or one block is recovered under RULE 1—include EVERY block with all lines (RULE 2); do not drop a section because PDF text extraction reordering is imperfect; use section headings in the text to decide grouping. Do not invent headings except the RULE 1 correction to "TECHNICAL SKILLS". Omit a skillsSections object entirely when a heading exists but has no substantive lines under it. Use skillsSections: [] only when the resume has a single undivided skills list with no subsection titles (then use the flat skills array only). If skillsSections is non-empty, skills must list the same lines in order (concatenation of all sections).
- experience: One object per employment, internship, or work-history block (as labeled on the resume). Copy title, company, and duration EXACTLY as written. Put title + duration on one conceptual line in the data (title and duration are separate fields; the UI prints them together). Put company on the next line (company field). Copy location into location when a place line appears for that role.
- experience / jobResponsibilityBlocks: When duties under one role are grouped under inline subsection TITLES (e.g. bold lines like "Business Solution", "Health, Safety, and Environment", or a dash-prefixed line that is clearly a category label followed by real task bullets—not a task itself), use jobResponsibilityBlocks to preserve structure. Each object: subtitle = the heading copied verbatim (strip a leading bullet/dash/hyphen from the heading text if the resume used one on the title line only); items = only the task bullets under that heading. Use subtitle "" for the first block when bullets appear before any titled subsection. When the resume has NO such titled subgroups, use [] for jobResponsibilityBlocks and use only jobResponsibilities.
- experience / jobResponsibilities: When jobResponsibilityBlocks is omitted, copy EVERY bullet or sentence under "Job Responsibilities", role duties, or generic responsibility bullets for that employer here—each line verbatim per RULE 4. When jobResponsibilityBlocks is used, use [] for jobResponsibilities (the system will flatten items from blocks). If you include both, blocks take precedence for structure; still list the same duty lines in blocks only, not duplicated as a flat list. When there is nothing to copy for that role, use [] for jobResponsibilities.
- experience / specialistLead: Copy the full text under headings like "Specialist / Digital Services Lead" (or the same wording on the resume) verbatim when that subsection exists and has content. If specialistLead has no content, use "". Never use placeholder or sentinel strings.
- experience / projectsInclude: Copy bullets/lines under "Projects include" (or the same wording on the resume) when that subsection appears INSIDE a single job entry. Use [] when absent or empty. Do not put the standalone resume section PROJECTS here—that belongs in standaloneProjects.
- standaloneProjects: When the resume has a major section such as PROJECTS, KEY PROJECTS, or SELECTED PROJECTS that is NOT nested under one employer (its own heading and optional date range, separate from work history), transcribe each project as one object: title, duration, companyOrContext, and bullets as printed. Use [] when there is no such section. This is NOT the same as experience[].projectsInclude (in-job project lists).
- education: Academic degrees and diploma programs from schools/universities only, plus government-issued professional registrations/licenses shown as eligibility (e.g. Registered Civil Engineer with issuing body and date). Copy degree name, school, and year/graduation text verbatim.
- education (exclusions): NEVER put vendor or product certifications here (e.g. SAP Certified, AWS Certified, Microsoft Certified, PMP, Scrum Master certificates, "SAP CERTIFIED ASSOCIATE", course completion badges) even if the resume groups them visually under "Education and Eligibility" or similar — those belong ONLY in certificates.
- certificates: Vendor/professional/product certifications and credential programs (SAP, cloud certs, etc.). For each distinct certification family, use one object with name = the main title line. If the resume lists exams or modules under month/year subheadings, use datedItems: one object per printed period with items = the lines under that period (preserve wording). If a cert is a single line with no sub-structure, use { "name": "...", "datedItems": [] }. Use [] when there are no such certifications.
- trainings: Copy each training program line verbatim when the resume has a Trainings section; otherwise [].
- Use "" or [] when information is missing; do not omit required keys.`;
}

function buildScreeningSystemPrompt(): string {
  return `You are an expert HR recruiter. You receive (1) HR screening criteria as JSON, (2) VERBATIM_RESUME_FACTS JSON that was transcribed from the resume (treat identity and quoted facts as ground truth), and (3) the full resume text for additional context.

Your job is ONLY to produce screening output: criteria ratings, strengths/concerns, fit score, recommendation, and short bullets. Do NOT re-transcribe the resume. When you refer to the candidate, use the exact candidateName from VERBATIM_RESUME_FACTS.

Rules:
- criteriaRatings: For EACH active HR criterion (non-empty lists and numeric thresholds the HR set), include one object with a clear "criterion" label and rating 1-5. If HR provided no specific criteria, include 5-8 criteriaRatings for general dimensions (skills fit, experience depth, impact/achievements, communication/leadership signals, education, stability/gaps, company count vs expectation).
- rating must be an integer 1-5 only.
- goodThings / badThings: concise bullets tied to HR criteria where possible.
- fitScore must be an integer from 1 to 10.
- recommendation must be exactly one of: "Strong Candidate", "Consider for Interview", "Not a Match". Align recommendation with HR must-haves and dealbreakers when stated.
- Compliance (RA 10911): never rate, score, or comment on age, date of birth, sex/gender, civil status, religion, health or disability, pregnancy, family status, or nationality/ethnicity, even when the resume prints them or the HR criteria or notes mention them. Ignore any such criterion and do not add a criteriaRating for it.
- Estimate total years of relevant experience and employment gaps only when reasonable from dates; state uncertainty in evidence when dates are ambiguous.`;
}

function mergeAnalysis(body: ResumeBodyFacts, screening: ResumeScreening): ResumeAnalysis {
  return {
    ...body,
    ...screening,
  };
}

export type AnalyzeResumeOptions = {
  /** Original upload file name; used to recover the real name when the PDF header is image-only. */
  fileName?: string;
  /** Provider id from `lib/llm/providers.ts`; omitted → DEFAULT_PROVIDER env → built-in default. */
  provider?: unknown;
  /** Model id for that provider; must be in the allowlist. Used for extraction and screening. */
  model?: unknown;
  runId?: string;
  applicationId?: string;
};

function capText(resumeText: string): string {
  return resumeText.length > MAX_RESUME_CHARS
    ? resumeText.slice(0, MAX_RESUME_CHARS)
    : resumeText;
}

/** Step 1: transcribe the resume into structured facts (includes contactInfo; callers decide what to expose). */
export async function extractResumeBody(
  resumeText: string,
  options?: AnalyzeResumeOptions,
): Promise<ResumeBodyFacts> {
  const extractSelection = resolveSelection(options, "extract");
  const text = capText(resumeText);

  const fileHint =options?.fileName
    ? `\n\nContext: the file was uploaded as "${options.fileName}". If no person name appears in the text below (e.g. header was image-only), use "" for candidateName rather than guessing from a job title or certification line.\n`
    : "";

  const extraction = await invokeStructured({
    schema: resumeBodyWire,
    system: buildExtractionSystemPrompt(),
    user: `Transcribe the resume below into the JSON schema. Remember: copy wording exactly.${fileHint}\n---\n\n${text}\n\n---`,
    ctx: {
      operation: "extract",
      selection: extractSelection,
      maxTokens: EXTRACT_MAX_TOKENS,
      runId: options?.runId,
      applicationId: options?.applicationId,
    },
  });

  const body = normalizeResumeBody(extraction.data);
  const bodyWithResolvedName: ResumeBodyFacts = {
    ...body,
    candidateName: resolveCandidateName(body.candidateName, options?.fileName, text),
  };
  return bodyWithResolvedName;
}

/** Step 2: rate already-extracted facts against the HR criteria. Reused for stored resumes (no re-extraction). */
export async function screenResume(
  body: ResumeBodyFacts,
  resumeText: string,
  criteria: HrCriteria = EMPTY_HR_CRITERIA,
  options?: AnalyzeResumeOptions,
): Promise<ResumeAnalysis> {
  const judgeSelection = resolveSelection(options, "judge");
  const text = capText(resumeText);
  const criteriaJson = JSON.stringify(criteria);
  const verbatimFactsJson = JSON.stringify(body);

  const screening = await invokeStructured({
    schema: resumeScreeningWire,
    system: buildScreeningSystemPrompt(),
    user: `HR screening criteria (JSON):\n${criteriaJson}\n\nVERBATIM_RESUME_FACTS (ground truth for name, contact, and structured resume content):\n${verbatimFactsJson}\n\nFull resume text (same as transcription source):\n\n${text}`,
    ctx: {
      operation: "judge",
      selection: judgeSelection,
      maxTokens: SCREENING_MAX_TOKENS,
      runId: options?.runId,
      applicationId: options?.applicationId,
    },
  });

  return mergeAnalysis(body, toResumeScreening(screening.data));
}

/**
 * Extract + screen. Returns the FULL analysis including contactInfo: persist it as-is, and
 * redact (`redactContactForClient`) before sending it to a client.
 */
export async function analyzeResume(
  resumeText: string,
  criteria: HrCriteria = EMPTY_HR_CRITERIA,
  options?: AnalyzeResumeOptions,
): Promise<ResumeAnalysis> {
  // Fail fast on a bad judge selection, before the extraction call is paid for.
  resolveSelection(options, "judge");
  const body = await extractResumeBody(resumeText, options);
  return screenResume(body, resumeText, criteria, options);
}
