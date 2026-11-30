/**
 * Phase 3 SQL against a real Postgres with pgvector. Skipped unless TEST_DATABASE_URL is set.
 * Runs in a throwaway schema with EMBEDDING_DIM=3 so vectors stay tiny. If the `vector` extension
 * is not installed yet, migration 005 installs it into that schema (dropped with it).
 *   TEST_DATABASE_URL=postgres://... npx vitest run tests/ragDb.integration.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({
  getEmbeddingConfig: () => ({ provider: "openai", model: "test-embed", dim: 3 }),
  embedTexts: async (texts: string[]) => texts.map((t, i) => [1, t.length % 7, i]),
}));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { embedResume } from "@/lib/rag/embedResume";
import { embedJobRequirements, insertRequirementVersion } from "@/lib/rag/jobRequirements";
import { explodeCriteria } from "@/lib/rag/requirements";
import { upsertCandidate } from "@/lib/records/candidates";
import { createResume } from "@/lib/records/resumes";
import { renderMigration } from "../scripts/renderMigration.mjs";
import { seniorDev } from "./fixtures/extractions";

const url = process.env.TEST_DATABASE_URL;
const schema = `rag_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const facts = { totalYears: 8, companyCount: 3, gaps: [], longestGapMonths: null };

describe.skipIf(!url)("RAG ingest (real Postgres + pgvector)", () => {
  let admin: Pool;
  let pool: Pool;
  let candidateId: string;
  let resumeId: string;

  const count = async (table: string) =>
    Number((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public` });

    const dir = path.join(process.cwd(), "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await pool.query(renderMigration(sql, { ...process.env, EMBEDDING_DIM: "3" }));
    }

    const candidate = await upsertCandidate(pool, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      phone: "",
      location: "",
      consentAt: new Date(),
      retainUntil: "2099-01-01",
    });
    candidateId = candidate.id;
    resumeId = (
      await createResume(pool, {
        candidateId,
        fileName: "jane.pdf",
        fileSha256: "sha-rag-1",
        rawText: "",
        ocr: false,
        extracted: seniorDev,
        facts,
      })
    ).id;
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("creates the hnsw and gin indexes", async () => {
    const res = await pool.query<{ indexname: string }>(
      "SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'resume_chunks'",
      [schema],
    );
    const names = res.rows.map((r) => r.indexname);
    expect(names).toContain("resume_chunks_embedding_idx");
    expect(names).toContain("resume_chunks_tsv_idx");
  });

  it("embeds a resume into 4-15 chunks, and a second run is a no-op", async () => {
    const first = await embedResume(pool, resumeId);
    expect(first).toMatchObject({ status: "embedded", model: "test-embed" });
    const n = await count("resume_chunks");
    expect(n).toBeGreaterThanOrEqual(4);
    expect(n).toBeLessThanOrEqual(15);

    expect(await embedResume(pool, resumeId)).toEqual({ status: "skipped" });
    expect(await count("resume_chunks")).toBe(n);

    const model = await pool.query("SELECT embedding_model FROM resumes WHERE id = $1", [resumeId]);
    expect(model.rows[0].embedding_model).toBe("test-embed");
  });

  it("answers cosine nearest-neighbour and keyword queries over the chunks", async () => {
    const near = await pool.query(
      "SELECT section FROM resume_chunks WHERE resume_id = $1 ORDER BY embedding <=> $2::vector LIMIT 3",
      [resumeId, "[1,0,0]"],
    );
    expect(near.rows.length).toBeGreaterThan(0);

    const kw = await pool.query(
      "SELECT section FROM resume_chunks WHERE resume_id = $1 AND tsv @@ plainto_tsquery('english', $2)",
      [resumeId, "PostgreSQL"],
    );
    expect(kw.rows.length).toBeGreaterThan(0);
  });

  it("rejects a vector of the wrong size", async () => {
    await expect(
      pool.query(
        `INSERT INTO resume_chunks (resume_id, section, ordinal, content, embedding)
         VALUES ($1, 'raw', 999, 'x', '[1,2]'::vector)`,
        [resumeId],
      ),
    ).rejects.toThrow(/3 dimensions/);
  });

  it("explodes saved criteria into requirement rows with embeddings (none for yoe)", async () => {
    const jobId = (
      await pool.query<{ id: string }>(
        "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ('J', 'jd', '{}') RETURNING id",
      )
    ).rows[0].id;

    await insertRequirementVersion(
      pool,
      jobId,
      1,
      explodeCriteria({
        ...EMPTY_HR_CRITERIA,
        mustHaveSkills: ["React"],
        niceToHaveSkills: ["Next.js"],
        minYearsExperience: 3,
      }),
    );
    expect(await embedJobRequirements(pool, jobId)).toBe(2);
    const rows = await pool.query(
      "SELECT kind, min_value, embedding IS NOT NULL AS has_embedding FROM job_requirements WHERE job_description_id = $1 ORDER BY ordinal",
      [jobId],
    );
    expect(rows.rows).toEqual([
      { kind: "must", min_value: null, has_embedding: true },
      { kind: "yoe", min_value: 3, has_embedding: false },
      { kind: "nice", min_value: null, has_embedding: true },
    ]);
  });

  it("deletes chunks with the candidate (retention purge cascades)", async () => {
    await pool.query("DELETE FROM candidates WHERE id = $1", [candidateId]);
    expect(await count("resume_chunks")).toBe(0);
  });
});
