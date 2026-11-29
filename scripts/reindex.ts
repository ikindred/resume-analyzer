/**
 * Re-embeds resume chunks and job requirements after an embedding-model change (same dimension),
 * and fills rows left unindexed by a failed embed. Usage:
 *   npm run reindex                      # resumes not on the current EMBEDDING_MODEL + all requirements
 *   npm run reindex -- --missing         # only rows with no embedding
 *   npm run reindex -- --force           # every resume, even if already on the current model
 *   npm run reindex -- --dry-run         # count only: no model calls, no writes
 * A different EMBEDDING_DIM needs a new migration first (the vector columns have a fixed size).
 */
import "./load-env.mjs";
import { getPool } from "../lib/db";
import { reindexAll } from "../lib/rag/reindex";

async function main() {
  const has = (flag: string) => process.argv.includes(flag);
  const dryRun = has("--dry-run");

  const counts = await reindexAll(getPool(), {
    missingOnly: has("--missing"),
    force: has("--force"),
    dryRun,
  });
  console.log(
    `${dryRun ? "[dry run] would reindex" : "Reindexed"} ${counts.resumes} resumes ` +
      `(${counts.chunks} chunks), ${counts.requirements} requirements; ` +
      `${counts.jobsBackfilled} jobs got requirement rows; ${counts.failedResumes} resumes failed.`,
  );
  if (counts.failedResumes > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await getPool().end().catch(() => {});
  });
