/**
 * Everything the candidate evidence page needs, in one call. Rank and the passed count come from
 * `getShortlist` so they always match the job page (the deterministic order, never recomputed here).
 */
import type { Queryable } from "@/lib/records/db";
import { getCandidate } from "@/lib/records/candidates";
import { getEvidenceChunks, type EvidenceChunk } from "@/lib/records/evidence";
import {
  getShortlist,
  type ShortlistItem,
  type ShortlistRequirement,
} from "@/lib/records/shortlist";

export interface ApplicationContact {
  fullName: string;
  email: string;
  phone: string;
  location: string;
}

export interface ApplicationDetail {
  job: { id: string; title: string };
  /** Includes `criteria` and `body`. */
  item: ShortlistItem;
  /** The requirements this application was scored on (older rows when it is stale). */
  requirements: ShortlistRequirement[];
  /** The job's current version; differs from `item.requirementsVersion` when stale. */
  currentRequirementsVersion: number;
  passedCount: number;
  screenedCount: number;
  chunks: EvidenceChunk[];
  /** Full contact: the candidate page is the one place that shows it (PLAN Phase 2). */
  contact: ApplicationContact;
  otherApplications: number;
}

export async function getApplicationDetail(
  db: Queryable,
  applicationId: string,
): Promise<ApplicationDetail | null> {
  const head = await db.query<{
    job_description_id: string;
    candidate_id: string;
    title: string | null;
  }>(
    `SELECT a.job_description_id, a.candidate_id, j.title
       FROM applications a JOIN job_descriptions j ON j.id = a.job_description_id
      WHERE a.id = $1`,
    [applicationId],
  );
  const row = head.rows[0];
  if (!row) return null;

  const shortlist = await getShortlist(db, row.job_description_id, { detailFor: applicationId });
  const item = shortlist.items.find((i) => i.applicationId === applicationId);
  // Not scored yet (a run is still judging it): there is nothing to show.
  if (!item) return null;

  const chunkIds = (item.criteria ?? []).flatMap((c) => c.evidenceChunkIds);
  const chunks = item.resumeId ? await getEvidenceChunks(db, item.resumeId, chunkIds) : [];

  const candidate = await getCandidate(db, row.candidate_id);
  const others = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM applications WHERE candidate_id = $1 AND id <> $2",
    [row.candidate_id, applicationId],
  );

  return {
    job: { id: row.job_description_id, title: row.title?.trim() || "Untitled job" },
    item,
    requirements: item.stale
      ? shortlist.olderRequirements.filter((r) => r.version === item.requirementsVersion)
      : shortlist.requirements,
    currentRequirementsVersion: shortlist.requirementsVersion,
    passedCount: shortlist.items.filter((i) => !i.gated).length,
    screenedCount: shortlist.items.length,
    chunks,
    contact: {
      fullName: candidate?.full_name ?? item.fullName,
      email: candidate?.email ?? "",
      phone: candidate?.phone ?? "",
      location: candidate?.location ?? "",
    },
    otherApplications: others.rows[0]?.n ?? 0,
  };
}
