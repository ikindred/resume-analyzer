/**
 * Deletes applicant records whose retention date has passed (RA 10173). Resumes and
 * applications cascade. Usage: `npm run purge-expired` (add `-- --dry-run` to only count).
 */
import "./load-env.mjs";
import { getPool } from "../lib/db";
import { withTransaction } from "../lib/records/db";
import { purgeExpired } from "../lib/records/purge";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const today = new Date().toISOString().slice(0, 10);

  const counts = await withTransaction(getPool(), (db) =>
    purgeExpired(db, today, { dryRun }),
  );
  console.log(
    `${dryRun ? "[dry run] would delete" : "Deleted"} ${counts.candidates} candidates ` +
      `(${counts.resumes} resumes, ${counts.applications} applications) retained until before ${today}.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await getPool().end().catch(() => {});
  });
