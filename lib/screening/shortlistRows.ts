/**
 * Plain rows for the shortlist table (a client component). Dates, contact details, the summary and
 * the resume body stay on the server; only what the table and the CSV export need crosses over.
 */
import type { ShortlistItem } from "@/lib/records/shortlist";

export type ShortlistRow = Pick<
  ShortlistItem,
  | "rank"
  | "applicationId"
  | "fullName"
  | "fileName"
  | "rankScore"
  | "gated"
  | "mustMet"
  | "mustTotal"
  | "stale"
  | "totalYears"
  | "source"
  | "status"
> & { title: string };

export function toShortlistRow(item: ShortlistItem): ShortlistRow {
  return {
    rank: item.rank,
    applicationId: item.applicationId,
    fullName: item.fullName,
    fileName: item.fileName,
    rankScore: item.rankScore,
    gated: item.gated,
    mustMet: item.mustMet,
    mustTotal: item.mustTotal,
    stale: item.stale,
    totalYears: item.totalYears,
    source: item.source,
    status: item.status,
    title: item.latestTitle,
  };
}

export function displayName(row: Pick<ShortlistRow, "fullName" | "fileName">): string {
  return row.fullName.trim() || row.fileName || "Unnamed candidate";
}

export function sourceLabel(source: string): string {
  return source === "talent_pool" ? "Talent pool" : "Upload";
}
