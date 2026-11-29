/**
 * One-off: copy `saved_candidates` into candidates / resumes / applications (Phase 2).
 * Idempotent and non-destructive: `saved_candidates` is left untouched until you verify the result.
 * Usage: `npm run backfill` (add `-- --dry-run` to only count rows still to migrate).
 */
import "./load-env.mjs";
import { getPool } from "../lib/db";
import { backfillLegacy } from "../lib/records/backfill";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const counts = await backfillLegacy(getPool(), { dryRun });
  console.log(dryRun ? "[dry run]" : "Backfill complete.", counts);
  if (counts.failed > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await getPool().end().catch(() => {});
  });
