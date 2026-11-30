/**
 * Phase 4 SQL against a real Postgres with pgvector. Skipped unless TEST_DATABASE_URL is set.
 * Runs in a throwaway schema with EMBEDDING_DIM=3 so vectors stay tiny (point it at a scratch DB).
 *   TEST_DATABASE_URL=postgres://... npx vitest run tests/runsDb.integration.test.ts
 * Written without being run against a live database: treat the first run as the real check.
 */
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { explodeCriteria } from "@/lib/rag/requirements";
import { insertRequirementVersion, setRequirementEmbeddings } from "@/lib/rag/jobRequirements";
import { retrieveEvidence } from "@/lib/rag/retrieve";
import { ensureApplication, upsertApplication } from "@/lib/records/applications";
import { upsertCandidate } from "@/lib/records/candidates";
import { replaceCriterionScores } from "@/lib/records/criterionScores";
import { toVectorLiteral } from "@/lib/rag/vector";
import { createRun, finishRunFile, getRun, insertRunFiles } from "@/lib/records/runs";
import { createResume } from "@/lib/records/resumes";
import { getShortlist } from "@/lib/records/shortlist";
import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { renderMigration } from "../scripts/renderMigration.mjs";
import { seniorDev } from "./fixtures/extractions";

const url = process.env.TEST_DATABASE_URL;
const schema = `runs_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const facts = { totalYears: 8, companyCount: 3, gaps: [], longestGapMonths: null };

describe.skipIf(!url)("screening pipeline SQL (real Postgres + pgvector)", () => {
  let admin: Pool;
  let pool: Pool;
  let jobId: string;
  let requirementId: string;
  let candidateId: string;
  let resumeId: string;
  const chunkIds: number[] = [];

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public` });

    const dir = path.join(process.cwd(), "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await pool.query(renderMigration(sql, { ...process.env, EMBEDDING_DIM: "3" }));
    }

    const criteria = { ...EMPTY_HR_CRITERIA, mustHaveSkills: ["React experience"] };
    jobId = (
      await pool.query<{ id: string }>(
        "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ('Dev', '', $1) RETURNING id",
        [criteria],
      )
    ).rows[0].id;
    await insertRequirementVersion(pool, jobId, 1, explodeCriteria(criteria));
    requirementId = (
      await pool.query<{ id: string }>("SELECT id FROM job_requirements WHERE job_description_id = $1", [jobId])
    ).rows[0].id;
    await setRequirementEmbeddings(pool, [requirementId], [[1, 0, 0]]);

    candidateId = (
      await upsertCandidate(pool, {
        fullName: "Jane Doe",
        email: "jane@example.com",
        phone: "",
        location: "",
        consentAt: new Date(),
        retainUntil: "2099-01-01",
      })
    ).id;
    resumeId = (
      await createResume(pool, {
        candidateId,
        fileName: "jane.pdf",
        fileSha256: "sha-runs-1",
        rawText: "",
        ocr: false,
        extracted: seniorDev,
        facts,
      })
    ).id;

    const chunks: Array<[number, string, number[]]> = [
      [1, "React frontend developer for five years", [1, 0, 0]],
      [2, "Accounting ledger and payroll", [0, 1, 0]],
      [3, "Kubernetes cluster operations", [0, 0, 1]],
    ];
    for (const [ordinal, content, vector] of chunks) {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO resume_chunks (resume_id, section, ordinal, content, meta, embedding)
         VALUES ($1, 'experience', $2, $3, $4, $5::vector) RETURNING id`,
        [resumeId, ordinal, content, { tag: `exp-${ordinal}` }, toVectorLiteral(vector)],
      );
      chunkIds.push(Number(res.rows[0].id));
    }
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("retrieves the closest chunk first (vector + keyword agree) and only this resume's chunks", async () => {
    const found = await retrieveEvidence(pool, { resumeId, requirementId, label: "React experience" });

    expect(found.length).toBeGreaterThan(0);
    expect(found[0]).toMatchObject({ id: chunkIds[0], tag: "exp-1" });
    expect(typeof found[0].id).toBe("number");
    const own = new Set(chunkIds);
    found.forEach((c) => expect(own.has(c.id)).toBe(true));
    expect(found.length).toBeLessThanOrEqual(5);
  });

  it("returns nothing for a requirement that has no embedding and no keyword hit", async () => {
    const other = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_requirements (job_description_id, ordinal, label, kind, weight)
         VALUES ($1, 99, 'zzzz qqqq', 'nice', 1) RETURNING id`,
        [jobId],
      )
    ).rows[0].id;
    expect(await retrieveEvidence(pool, { resumeId, requirementId: other, label: "zzzz qqqq" })).toEqual([]);
  });

  it("writes scores with bigint[] evidence and lists them ranked, gated last", async () => {
    const runId = await createRun(pool, {
      jobDescriptionId: jobId,
      provider: "openai",
      extractModel: "gpt-4o-mini",
      judgeModel: "gpt-4o-mini",
      embeddingModel: "test-embed",
      requirementsVersion: 1,
      total: 1,
    });
    const early = await ensureApplication(pool, { candidateId, jobDescriptionId: jobId, resumeId, runId });

    const saved = await upsertApplication(pool, {
      candidateId,
      jobDescriptionId: jobId,
      resumeId,
      rankScore: 88.5,
      gated: false,
      runId,
      summary: { version: 2, strengths: ["s"], concerns: [], gates: { failed: [], unknown: [] } },
    });
    expect(saved.id).toBe(early.id);
    await replaceCriterionScores(pool, saved.id, [
      { requirementId, rating: 5, confidence: 0.9, evidenceChunkIds: [chunkIds[0]], rationale: "React." },
    ]);

    const stored = await pool.query<{ evidence_chunk_ids: string[] }>(
      "SELECT evidence_chunk_ids FROM criterion_scores WHERE application_id = $1",
      [saved.id],
    );
    expect(stored.rows[0].evidence_chunk_ids.map(Number)).toEqual([chunkIds[0]]);

    // Every cited chunk belongs to the application's resume.
    const orphans = await pool.query(
      `SELECT 1 FROM criterion_scores cs
         JOIN applications a ON a.id = cs.application_id
        WHERE a.id = $1
          AND EXISTS (SELECT 1 FROM unnest(cs.evidence_chunk_ids) AS id
                       WHERE NOT EXISTS (SELECT 1 FROM resume_chunks rc WHERE rc.id = id AND rc.resume_id = a.resume_id))`,
      [saved.id],
    );
    expect(orphans.rowCount).toBe(0);

    const { items, requirements } = await getShortlist(pool, jobId, { detail: true });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ rank: 1, rankScore: 88.5, mustMet: 1, mustTotal: 1, totalYears: 8 });
    expect(items[0].criteria?.[0].evidenceChunkIds).toEqual([chunkIds[0]]);
    expect(requirements.find((r) => r.id === requirementId)?.metCount).toBe(1);
  });

  it("settles files once and finishes the run when the last one settles", async () => {
    const runId = await createRun(pool, {
      jobDescriptionId: jobId,
      provider: "anthropic",
      extractModel: "claude-haiku-5-5",
      judgeModel: "claude-sonnet-5-5",
      embeddingModel: "test-embed",
      requirementsVersion: 1,
      total: 2,
    });
    const [f1, f2] = await insertRunFiles(pool, runId, [
      { fileName: "a.pdf", fileSha256: "h1", content: Buffer.from("a") },
      { fileName: "b.pdf", fileSha256: "h2", content: Buffer.from("b") },
    ]);
    const applicationId = (
      await upsertApplication(pool, {
        candidateId,
        jobDescriptionId: jobId,
        resumeId,
        rankScore: 50,
        summary: null,
      })
    ).id;

    expect(await finishRunFile(pool, f1, { status: "done", applicationId })).toBe(true);
    expect(await finishRunFile(pool, f1, { status: "done", applicationId })).toBe(false);
    expect((await getRun(pool, runId))?.status).toBe("running");

    expect(await finishRunFile(pool, f2, { status: "failed", error: "bad file" })).toBe(true);
    const run = await getRun(pool, runId);
    expect(run).toMatchObject({ status: "done", total: 2, completed: 1, failed: 1 });
    expect(run?.finishedAt).not.toBeNull();

    const bytes = await pool.query("SELECT count(*)::int AS n FROM run_files WHERE run_id = $1 AND content IS NOT NULL", [runId]);
    expect(bytes.rows[0].n).toBe(0);
  });

  it("marks a run failed when no file succeeded", async () => {
    const runId = await createRun(pool, {
      jobDescriptionId: jobId,
      provider: "openai",
      extractModel: "gpt-4o-mini",
      judgeModel: "gpt-4o-mini",
      embeddingModel: "test-embed",
      requirementsVersion: 1,
      total: 1,
    });
    const [f1] = await insertRunFiles(pool, runId, [{ fileName: "a.pdf", fileSha256: "h3", content: Buffer.from("a") }]);
    await finishRunFile(pool, f1, { status: "failed", error: "unreadable" });
    expect(await getRun(pool, runId)).toMatchObject({ status: "failed", error: "Every file failed." });
  });
});
