/**
 * Phase 6 SQL against a real Postgres with pgvector. Skipped unless TEST_DATABASE_URL is set.
 * Runs in a throwaway schema with EMBEDDING_DIM=3. WRITTEN WITHOUT BEING RUN (like the Phase 2-4
 * integration tests): run it against a scratch database before trusting the SQL.
 *   TEST_DATABASE_URL=postgres://... npx vitest run tests/poolDb.integration.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/llm/embeddings", () => ({
  getEmbeddingConfig: () => ({ provider: "openai", model: "test-embed", dim: 3 }),
  embedTexts: async (texts: string[]) => texts.map(() => [1, 0, 0]),
}));

import { fetchAnchors } from "@/lib/screening/calibration";
import { resolvePoolEntries } from "@/lib/talent/addToJob";
import { findJobMatches, searchPool } from "@/lib/talent/search";
import { renderMigration } from "../scripts/renderMigration.mjs";

const url = process.env.TEST_DATABASE_URL;
const schema = `pool_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const facts = { totalYears: 8, companyCount: 3, gaps: [], longestGapMonths: null };

describe.skipIf(!url)("talent pool SQL (real Postgres + pgvector)", () => {
  let admin: Pool;
  let pool: Pool;
  const ids = { jobA: "", jobB: "", reqMust: "" };
  const cand: Record<string, { candidate: string; resume: string }> = {};

  const one = async (sql: string, values: unknown[] = []) => (await pool.query(sql, values)).rows[0];

  async function addCandidate(key: string, retainUntil: string, chunkVector: string, text: string) {
    const c = await one(
      "INSERT INTO candidates (full_name, email_hash, retain_until) VALUES ($1, $2, $3) RETURNING id",
      [key, `hash-${key}`, retainUntil],
    );
    const r = await one(
      `INSERT INTO resumes (candidate_id, file_name, file_sha256, raw_text, extracted, facts, embedding_model)
       VALUES ($1, $2, $3, '', '{}', $4, 'test-embed') RETURNING id`,
      [c.id, `${key}.pdf`, `sha-${key}`, facts],
    );
    await pool.query(
      `INSERT INTO resume_chunks (resume_id, section, ordinal, content, meta, embedding)
       VALUES ($1, 'experience', 1, $2, '{"tag":"exp-1"}', $3::vector)`,
      [r.id, text, chunkVector],
    );
    cand[key] = { candidate: c.id, resume: r.id };
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public` });

    const dir = path.join(process.cwd(), "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await pool.query(renderMigration(sql, { ...process.env, EMBEDDING_DIM: "3" }));
    }

    await addCandidate("near", "2099-01-01", "[1,0,0]", "Built React payments flows");
    await addCandidate("far", "2099-01-01", "[0,1,0]", "Managed a warehouse");
    await addCandidate("expired", "2000-01-01", "[1,0,0]", "Built React payments flows");

    ids.jobA = (await one("INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ('A', '', '{}') RETURNING id")).id;
    ids.jobB = (await one("INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ('B', '', '{}') RETURNING id")).id;
    ids.reqMust = (
      await one(
        `INSERT INTO job_requirements (job_description_id, ordinal, label, kind, weight, embedding)
         VALUES ($1, 1, 'React payments', 'must', 5, '[1,0,0]') RETURNING id`,
        [ids.jobA],
      )
    ).id;
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("free search ranks the matching resume first, cites its chunk and never returns an expired applicant", async () => {
    const hits = await searchPool(pool, { query: "react payments" });

    const names = hits.map((h) => h.fullName);
    expect(names[0]).toBe("near");
    expect(names).not.toContain("expired");
    expect(hits[0].snippet?.tag).toContain("exp-1");
  });

  it("filters before ranking", async () => {
    const strict = await searchPool(pool, { query: "react payments", filters: { minYears: 20 } });
    expect(strict).toEqual([]);
    const skill = await searchPool(pool, { query: "react payments", filters: { skills: ["warehouse"] } });
    expect(skill.map((h) => h.fullName)).toEqual(["far"]);
  });

  it("matches a job's must-haves and skips applicants who already applied to it", async () => {
    const before = await findJobMatches(pool, ids.jobA, { minSim: 0.9 });
    expect(before[0]).toMatchObject({ allMet: true });
    expect(before.map((m) => m.candidateId)).toContain(cand.near.candidate);
    expect(before.map((m) => m.candidateId)).not.toContain(cand.expired.candidate);
    expect(before.find((m) => m.candidateId === cand.far.candidate)?.allMet).toBe(false);

    await pool.query("INSERT INTO applications (candidate_id, job_description_id, resume_id) VALUES ($1, $2, $3)", [
      cand.near.candidate,
      ids.jobA,
      cand.near.resume,
    ]);
    const after = await findJobMatches(pool, ids.jobA, { minSim: 0.9 });
    expect(after.map((m) => m.candidateId)).not.toContain(cand.near.candidate);
  });

  it("resolves pool entries: latest indexed resume, expired and already-applied skipped", async () => {
    const result = await resolvePoolEntries(pool, ids.jobA, [
      cand.near.candidate,
      cand.far.candidate,
      cand.expired.candidate,
    ]);
    expect(result.entries.map((e) => e.candidateId)).toEqual([cand.far.candidate]);
    expect(result.skipped).toEqual([
      { candidateId: cand.near.candidate, reason: "already_on_job" },
      { candidateId: cand.expired.candidate, reason: "expired" },
    ]);
  });

  it("run_files accepts a byte-less pool entry that points at a stored resume", async () => {
    const run = await one(
      `INSERT INTO screening_runs (job_description_id, provider, extract_model, judge_model, embedding_model, total)
       VALUES ($1, 'anthropic', 'm', 'm', 'test-embed', 1) RETURNING id`,
      [ids.jobB],
    );
    const file = await one(
      "INSERT INTO run_files (run_id, file_name, file_sha256, resume_id) VALUES ($1, 'far.pdf', 'sha-far', $2) RETURNING content, resume_id",
      [run.id, cand.far.resume],
    );
    expect(file).toEqual({ content: null, resume_id: cand.far.resume });
  });

  it("finds calibration anchors only from recruiter-rated applications on a similar requirement", async () => {
    const app = await one(
      `INSERT INTO applications (candidate_id, job_description_id, resume_id, recruiter_rating, rank_score)
       VALUES ($1, $2, $3, 4, 80) RETURNING id`,
      [cand.far.candidate, ids.jobA, cand.far.resume],
    );
    const chunk = await one("SELECT id FROM resume_chunks WHERE resume_id = $1", [cand.far.resume]);
    await pool.query(
      "INSERT INTO criterion_scores (application_id, requirement_id, rating, evidence_chunk_ids) VALUES ($1, $2, 4, $3)",
      [app.id, ids.reqMust, [chunk.id]],
    );
    const reqB = await one(
      `INSERT INTO job_requirements (job_description_id, ordinal, label, kind, weight, embedding)
       VALUES ($1, 1, 'React payments', 'must', 5, '[1,0,0]') RETURNING id`,
      [ids.jobB],
    );
    const current = await one(
      "INSERT INTO applications (candidate_id, job_description_id, resume_id) VALUES ($1, $2, $3) RETURNING id",
      [cand.near.candidate, ids.jobB, cand.near.resume],
    );

    const anchors = await fetchAnchors(pool, { requirementId: reqB.id, applicationId: current.id });

    expect(anchors).toEqual([{ label: "React payments", rating: 4, evidence: ["Managed a warehouse"] }]);

    // Un-rated applications are not anchors.
    await pool.query("UPDATE applications SET recruiter_rating = NULL WHERE id = $1", [app.id]);
    expect(await fetchAnchors(pool, { requirementId: reqB.id, applicationId: current.id })).toEqual([]);
  });
});
