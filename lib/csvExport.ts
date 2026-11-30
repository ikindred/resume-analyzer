import type { ShortlistItem } from "@/lib/records/shortlist";
import { RECOMMENDATION_LABEL } from "@/lib/scoring/recommendation";

/**
 * Applicant-controlled text (names, file names) goes into a spreadsheet, so a leading `=`, `+`,
 * `-` or `@` is neutralised to stop it running as a formula (CSV injection).
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function csvEscape(value: unknown): string {
  const raw = value == null ? "" : String(value);
  const s = FORMULA_START.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

type CsvItem = Pick<
  ShortlistItem,
  | "rank"
  | "fullName"
  | "fileName"
  | "rankScore"
  | "gated"
  | "mustMet"
  | "mustTotal"
  | "totalYears"
  | "source"
  | "status"
  | "recommendation"
  | "lacking"
>;

const HEADER = [
  "rank",
  "candidateName",
  "fileName",
  "score",
  "recommendation",
  "lackingMustHaves",
  "gated",
  "mustHavesMet",
  "yearsExperience",
  "source",
  "status",
];

/** `shortlist-senior-full-stack-developer-2026-11-30.csv`; the title is reduced to a safe slug. */
export function shortlistCsvFileName(jobTitle: string, date: Date = new Date()): string {
  const slug = jobTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `shortlist-${slug || "job"}-${date.toISOString().slice(0, 10)}.csv`;
}

export function buildShortlistCsv(items: ReadonlyArray<CsvItem>): string {
  const rows = items.map((i) =>
    [
      i.rank,
      i.fullName,
      i.fileName,
      i.rankScore.toFixed(1),
      RECOMMENDATION_LABEL[i.recommendation],
      [...i.lacking.must, ...i.lacking.facts].join("; "),
      i.gated ? "Yes" : "No",
      `${i.mustMet}/${i.mustTotal}`,
      i.totalYears === null ? "" : i.totalYears.toFixed(1),
      i.source,
      i.status,
    ]
      .map(csvEscape)
      .join(","),
  );
  return [HEADER.join(","), ...rows].join("\n");
}
