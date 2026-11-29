/**
 * Deterministic resume facts computed in code, never by an LLM (CLAUDE.md):
 * total years of experience, company count and employment gaps.
 *
 * Rules:
 * - `duration` is free text copied from the resume. Each role needs exactly two
 *   date tokens (start, end); anything else is "unparseable".
 * - Tokens: "Jan 2020", "January 2020", "Sept 2019", "03/2018", "2018-03",
 *   year-only "2019" and Present / Current / Now / To date / Till date / Ongoing.
 * - Year-only start → January, year-only end → December. End is clamped to `now`.
 * - Months are inclusive: Jan 2020 – Dec 2020 is 12 months.
 * - Overlapping or back-to-back roles merge into one span, so they are never
 *   double-counted. A gap is the number of whole months strictly between spans.
 * - If any role is unparseable, `totalYears`, `gaps` and `longestGapMonths` are
 *   `null` (a partial total would silently be wrong). `companyCount` needs no
 *   dates, so it is always computed.
 * - No roles at all is a valid input: 0 years, no gaps.
 */
import type { ExperienceEntry } from "@/lib/analyzeResume";

export type FactsInput = Pick<ExperienceEntry, "company" | "duration">;

export interface ExperienceGap {
  /** Company of the role that ended right before the gap. */
  after: string;
  months: number;
}

export interface ResumeFacts {
  totalYears: number | null;
  companyCount: number;
  gaps: ExperienceGap[] | null;
  longestGapMonths: number | null;
}

/** Inclusive month range; a month is `year * 12 + (month - 1)`. */
export interface MonthRange {
  start: number;
  end: number;
}

const MONTH_NAMES: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7,
  august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8,
  sept: 9, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MONTH_PATTERN =
  "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec";

/** One date token per match; alternatives are ordered most specific first. */
const TOKEN_RE = new RegExp(
  [
    `\\b(${MONTH_PATTERN})\\b\\.?\\s*,?\\s*(\\d{4})`, // 1,2: month name + year
    `\\b(\\d{1,2})\\s*/\\s*(\\d{4})`, // 3,4: mm/yyyy
    `\\b(\\d{4})\\s*-\\s*(\\d{1,2})(?!\\d)`, // 5,6: yyyy-mm
    `\\b(present)\\b`, // 7
    `\\b(\\d{4})\\b`, // 8: year only
  ].join("|"),
  "g",
);

interface DateToken {
  year: number | null; // null = present
  month: number | null; // null = not given
}

const toIndex = (year: number, month: number): number => year * 12 + (month - 1);
const isMonth = (m: number): boolean => m >= 1 && m <= 12;

function normalize(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ") // "(2 yrs 3 mos)"
    .replace(/[‐-―−]/g, "-")
    .replace(/\b(?:till|until|up\s+to|to)\s+date\b/g, " present ")
    .replace(/\b(?:currently|current|now|today|ongoing)\b/g, " present ");
}

function readTokens(normalized: string): DateToken[] | null {
  const tokens: DateToken[] = [];
  for (const m of Array.from(normalized.matchAll(TOKEN_RE))) {
    if (m[1]) {
      tokens.push({ year: Number(m[2]), month: MONTH_NAMES[m[1]] });
    } else if (m[3]) {
      const month = Number(m[3]);
      if (!isMonth(month)) return null;
      tokens.push({ year: Number(m[4]), month });
    } else if (m[5]) {
      const month = Number(m[6]);
      if (!isMonth(month)) return null;
      tokens.push({ year: Number(m[5]), month });
    } else if (m[7]) {
      tokens.push({ year: null, month: null });
    } else {
      tokens.push({ year: Number(m[8]), month: null });
    }
  }
  return tokens;
}

/** Parse a free-text duration into an inclusive month range, or `null`. */
export function parseDuration(
  duration: string,
  now: Date = new Date(),
): MonthRange | null {
  const tokens = readTokens(normalize(duration ?? ""));
  if (!tokens || tokens.length !== 2) return null;

  const nowIndex = toIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  const [from, to] = tokens;
  if (from.year === null) return null; // "Present - 2020" makes no sense

  const start = toIndex(from.year, from.month ?? 1);
  const rawEnd =
    to.year === null ? nowIndex : toIndex(to.year, to.month ?? 12);
  const end = Math.min(rawEnd, nowIndex);

  if (start > end) return null;
  return { start, end };
}

function normalizeCompany(name: string): string {
  return name
    .toLowerCase()
    .replace(/[\s.,;:!?'"()[\]{}\-_/\\&|*#@]+/g, " ")
    .trim();
}

interface Span extends MonthRange {
  /** Company of the role that ends this span. */
  endCompany: string;
}

export function computeFacts(
  experience: readonly FactsInput[],
  options: { now?: Date } = {},
): ResumeFacts {
  const now = options.now ?? new Date();

  const companyCount = new Set(
    experience.map((e) => normalizeCompany(e.company ?? "")).filter(Boolean),
  ).size;

  const roles: Array<MonthRange & { company: string }> = [];
  for (const e of experience) {
    const range = parseDuration(e.duration, now);
    if (!range) {
      return { totalYears: null, companyCount, gaps: null, longestGapMonths: null };
    }
    roles.push({ ...range, company: e.company ?? "" });
  }

  const sorted = [...roles].sort((a, b) => a.start - b.start || a.end - b.end);
  const spans: Span[] = [];
  for (const role of sorted) {
    const last = spans[spans.length - 1];
    if (last && role.start <= last.end + 1) {
      if (role.end > last.end) {
        last.end = role.end;
        last.endCompany = role.company;
      }
    } else {
      spans.push({ start: role.start, end: role.end, endCompany: role.company });
    }
  }

  const totalMonths = spans.reduce((sum, s) => sum + (s.end - s.start + 1), 0);
  const gaps: ExperienceGap[] = spans.slice(1).map((s, i) => ({
    after: spans[i].endCompany,
    months: s.start - spans[i].end - 1,
  }));

  return {
    totalYears: Math.round((totalMonths / 12) * 10) / 10,
    companyCount,
    gaps,
    longestGapMonths: gaps.reduce((max, g) => Math.max(max, g.months), 0),
  };
}
