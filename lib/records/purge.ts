import type { Queryable } from "@/lib/records/db";

export interface PurgeCounts {
  candidates: number;
  resumes: number;
  applications: number;
}

/**
 * Deletes candidates whose `retain_until` is before `today` (ISO date). Resumes and applications
 * go with them via ON DELETE CASCADE. Candidates with a NULL `retain_until` are never purged.
 * Counts are taken first, so `dryRun` reports exactly what a real run would delete.
 */
export async function purgeExpired(
  db: Queryable,
  today: string,
  options: { dryRun?: boolean } = {},
): Promise<PurgeCounts> {
  const counted = await db.query<PurgeCounts>(
    `SELECT
       (SELECT count(*) FROM candidates WHERE retain_until < $1::date)::int AS candidates,
       (SELECT count(*) FROM resumes r JOIN candidates c ON c.id = r.candidate_id
         WHERE c.retain_until < $1::date)::int AS resumes,
       (SELECT count(*) FROM applications a JOIN candidates c ON c.id = a.candidate_id
         WHERE c.retain_until < $1::date)::int AS applications`,
    [today],
  );
  const counts = counted.rows[0];

  if (!options.dryRun && counts.candidates > 0) {
    await db.query("DELETE FROM candidates WHERE retain_until < $1::date", [today]);
  }
  return counts;
}
