/**
 * v2.1 acceptance criteria against a real Postgres (PLAN §7.5). Skipped unless TEST_DATABASE_URL is set.
 * Everything runs in a throwaway schema (created and dropped here), so it never touches real tables.
 *   TEST_DATABASE_URL=postgres://... npx vitest run tests/deletes.integration.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderMigration } from "../scripts/renderMigration.mjs";

vi.mock("@/lib/llm/embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm/embeddings")>()),
  embedTexts: vi.fn(async (texts: string[]) => {
    const dim = Number(process.env.EMBEDDING_DIM ?? 1536);
    return texts.map(() => Array.from({ length: dim }, (_, k) => (k === 1 ? 1 : 0)));
  }),
}));

import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import { insertRequirementVersion } from "@/lib/rag/jobRequirements";
import { deleteCandidate, deleteResume, getDeletePreview } from "@/lib/records/deletion";
import { deleteJob, getJobDetail, listJobs, updateJob } from "@/lib/records/jobs";
import { getShortlist } from "@/lib/records/shortlist";
import { findStaleEntries } from "@/lib/screening/rescore";

// Every query is a network round trip (~450 ms to the dev database), and these tests seed dozens.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const url = process.env.TEST_DATABASE_URL;
const schema = `deletes_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
// The vector size migration 005 checks against the real tables, so the tests use the configured one.
const DIM = Number(process.env.EMBEDDING_DIM ?? 1536);
const UNIT_VECTOR = `[${Array.from({ length: DIM }, (_, k) => (k === 0 ? 1 : 0)).join(",")}]`;

describe.skipIf(!url)("jobs module and delete flows (real Postgres)", () => {
  let admin: Pool;
  let pool: Pool;
  let seq = 0;

  const one = async <T>(sql: string, values: unknown[] = []): Promise<T> =>
    (await pool.query(sql, values)).rows[0] as T;
  const count = async (table: string, where = "true", values: unknown[] = []): Promise<number> =>
    Number((await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values)).n);

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public` });

    const dir = path.join(process.cwd(), "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      await pool.query(renderMigration(fs.readFileSync(path.join(dir, file), "utf8"), { ...process.env, EMBEDDING_DIM: String(DIM) }));
    }
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  async function seedJob(title = "Senior Dev") {
    const jobId = (
      await one<{ id: string }>(
        "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ($1, 'jd', $2) RETURNING id",
        [title, EMPTY_HR_CRITERIA],
      )
    ).id;
    await insertRequirementVersion(pool, jobId, 1, [
      { ordinal: 1, kind: "must", label: "React", weight: 5, minValue: null },
      { ordinal: 2, kind: "nice", label: "AWS", weight: 2, minValue: null },
    ]);
    await pool.query("UPDATE job_requirements SET embedding = $2::vector WHERE job_description_id = $1", [
      jobId,
      UNIT_VECTOR,
    ]);
    return jobId;
  }

  async function seedCandidate(name: string, email: string) {
    return (
      await one<{ id: string }>(
        "INSERT INTO candidates (full_name, email, email_hash) VALUES ($1, $2, $3) RETURNING id",
        [name, email, `hash-${email}`],
      )
    ).id;
  }

  async function seedResume(candidateId: string, sha: string) {
    const resumeId = (
      await one<{ id: string }>(
        `INSERT INTO resumes (candidate_id, file_name, file_sha256, raw_text, extracted, facts, embedding_model)
         VALUES ($1, $2, $3, 'resume text', '{}', '{}', 'test') RETURNING id`,
        [candidateId, `${sha}.pdf`, sha],
      )
    ).id;
    await pool.query(
      "INSERT INTO resume_chunks (resume_id, section, ordinal, content, embedding) VALUES ($1, 'raw', 1, 'chunk', $2::vector)",
      [resumeId, UNIT_VECTOR],
    );
    return resumeId;
  }

  /** An application scored on `version`, with scores, a question, a usage row and a run file. */
  async function seedApplication(candidateId: string, jobId: string, resumeId: string, version = 1) {
    const appId = (
      await one<{ id: string }>(
        `INSERT INTO applications (candidate_id, job_description_id, resume_id, rank_score, requirements_version)
         VALUES ($1, $2, $3, 80, $4) RETURNING id`,
        [candidateId, jobId, resumeId, version],
      )
    ).id;
    const requirements = await pool.query<{ id: string }>(
      "SELECT id FROM job_requirements WHERE job_description_id = $1 AND version = $2",
      [jobId, version],
    );
    for (const r of requirements.rows) {
      await pool.query("INSERT INTO criterion_scores (application_id, requirement_id, rating) VALUES ($1, $2, 4)", [appId, r.id]);
    }
    await pool.query(
      "INSERT INTO interview_questions (application_id, topic, question, why) VALUES ($1, 't', 'q', 'w')",
      [appId],
    );
    const runId = (
      await one<{ id: string }>(
        `INSERT INTO screening_runs (job_description_id, provider, extract_model, judge_model, embedding_model)
         VALUES ($1, 'anthropic', 'x', 'y', 'z') RETURNING id`,
        [jobId],
      )
    ).id;
    await pool.query(
      "INSERT INTO llm_usage (run_id, application_id, operation, provider, model) VALUES ($1, $2, 'judge', 'anthropic', 'y')",
      [runId, appId],
    );
    await pool.query(
      "INSERT INTO run_files (run_id, file_name, file_sha256, status, application_id) VALUES ($1, 'jane-doe-cv.pdf', 'sha', 'done', $2)",
      [runId, appId],
    );
    return { appId, runId };
  }

  it("deletes a candidate: zero referencing rows, billing kept without a link, a log without personal data", async () => {
    const n = ++seq;
    const jobId = await seedJob();
    const candidateId = await seedCandidate("Jane Doe", `jane${n}@example.com`);
    const resumeId = await seedResume(candidateId, `sha-cand-${n}`);
    const { appId, runId } = await seedApplication(candidateId, jobId, resumeId);

    const preview = await getDeletePreview(pool, candidateId);
    expect(preview).toMatchObject({ name: "Jane Doe", applications: 1, jobs: ["Senior Dev"] });
    expect(preview?.resumes).toHaveLength(1);

    const result = await deleteCandidate(pool, candidateId);

    expect(result).toMatchObject({ ok: true, counts: { resumes: 1, chunks: 1, applications: 1, scores: 2, questions: 1 } });
    expect(await count("candidates", "id = $1", [candidateId])).toBe(0);
    expect(await count("resumes", "candidate_id = $1", [candidateId])).toBe(0);
    expect(await count("resume_chunks", "resume_id = $1", [resumeId])).toBe(0);
    expect(await count("applications", "candidate_id = $1", [candidateId])).toBe(0);
    expect(await count("criterion_scores", "application_id = $1", [appId])).toBe(0);
    expect(await count("interview_questions", "application_id = $1", [appId])).toBe(0);
    expect(await count("run_files", "run_id = $1", [runId])).toBe(0);

    // Billing history stays, with no link to the person.
    const usage = await pool.query("SELECT application_id FROM llm_usage WHERE run_id = $1", [runId]);
    expect(usage.rows).toEqual([{ application_id: null }]);

    const log = await one<Record<string, unknown>>("SELECT * FROM deletion_log WHERE entity_id = $1", [candidateId]);
    expect(log).toMatchObject({ entity: "candidate", action: "deleted", reason: "recruiter_request" });
    expect(log.counts).toMatchObject({ resumes: 1, applications: 1, fileHashes: [`sha-cand-${n}`] });
    const logText = JSON.stringify(log).toLowerCase();
    ["jane", "doe", "example.com", "resume text"].forEach((secret) => expect(logText).not.toContain(secret));

    // Deleting again is a clean "not found".
    expect(await deleteCandidate(pool, candidateId)).toEqual({ ok: false, reason: "not_found" });
  });

  it("deletes one resume only: the candidate and their other resume stay, the same file is new again", async () => {
    const n = ++seq;
    const jobId = await seedJob();
    const otherJobId = await seedJob("Other job");
    const candidateId = await seedCandidate("Sam Reyes", `sam${n}@example.com`);
    const wrong = await seedResume(candidateId, `sha-wrong-${n}`);
    const right = await seedResume(candidateId, `sha-right-${n}`);
    const onWrong = await seedApplication(candidateId, jobId, wrong);
    const onRight = await seedApplication(candidateId, otherJobId, right);

    const result = await deleteResume(pool, wrong);

    expect(result).toMatchObject({ ok: true, counts: { resumes: 1, chunks: 1, applications: 1, scores: 2, questions: 1 } });
    expect(await count("candidates", "id = $1", [candidateId])).toBe(1);
    expect(await count("resumes", "id = $1", [wrong])).toBe(0);
    expect(await count("resume_chunks", "resume_id = $1", [wrong])).toBe(0);
    expect(await count("applications", "id = $1", [onWrong.appId])).toBe(0);
    expect(await count("criterion_scores", "application_id = $1", [onWrong.appId])).toBe(0);
    expect(await count("run_files", "run_id = $1", [onWrong.runId])).toBe(0);
    // The other resume keeps its application, scores and run file.
    expect(await count("resumes", "id = $1", [right])).toBe(1);
    expect(await count("applications", "id = $1", [onRight.appId])).toBe(1);
    expect(await count("criterion_scores", "application_id = $1", [onRight.appId])).toBe(2);
    expect(await count("run_files", "run_id = $1", [onRight.runId])).toBe(1);
    expect((await pool.query("SELECT application_id FROM llm_usage WHERE run_id = $1", [onWrong.runId])).rows).toEqual([
      { application_id: null },
    ]);

    const log = await one<Record<string, unknown>>("SELECT * FROM deletion_log WHERE entity_id = $1", [wrong]);
    expect(log).toMatchObject({ entity: "resume", action: "deleted", file_sha256: `sha-wrong-${n}`, reason: "wrong_resume" });

    // The unique file hash is free again: a re-upload is processed as a new resume.
    await expect(seedResume(candidateId, `sha-wrong-${n}`)).resolves.toBeTruthy();
  });

  it("removes the v1 copy in saved_candidates together with a backfilled resume", async () => {
    const n = ++seq;
    const legacy = await one<{ id: string }>(
      "INSERT INTO saved_candidates (file_name, analysis) VALUES ('old.pdf', '{\"candidateName\":\"Old Person\"}') RETURNING id",
    );
    const candidateId = await seedCandidate("Old Person", `old${n}@example.com`);
    await seedResume(candidateId, `legacy:${legacy.id}`);

    await deleteCandidate(pool, candidateId);

    expect(await count("saved_candidates", "id = $1", [legacy.id])).toBe(0);
  });

  it("an edit that changes the requirements bumps the version, keeps old rows and makes scores stale until re-scored", async () => {
    const n = ++seq;
    const jobId = await seedJob("Versioned");
    const candidateId = await seedCandidate("Kim Cruz", `kim${n}@example.com`);
    const resumeId = await seedResume(candidateId, `sha-ver-${n}`);
    const { appId } = await seedApplication(candidateId, jobId, resumeId, 1);

    const detail = await getJobDetail(pool, jobId);
    expect(detail?.requirementsVersion).toBe(1);
    const same = await updateJob(pool, jobId, {
      title: "Versioned (renamed)",
      requirements: detail!.requirements.map((r) => ({ kind: r.kind, label: r.label, weight: r.weight, minValue: r.minValue })),
    });
    expect(same).toMatchObject({ ok: true, bumped: false, requirementsVersion: 1 });
    expect((await findStaleEntries(pool, jobId))).toEqual([]);

    const changed = await updateJob(pool, jobId, {
      requirements: [
        { kind: "must", label: "react", weight: 3 },
        { kind: "must", label: "Node.js", weight: 5 },
      ],
    });
    expect(changed).toMatchObject({ ok: true, bumped: true, requirementsVersion: 2, embedded: true });

    // Old rows stay for the old scores; the new version exists; every non-yoe label is embedded
    // ("react" copied from the old "React" row, "Node.js" embedded after the commit).
    expect(await count("job_requirements", "job_description_id = $1 AND version = 1", [jobId])).toBe(2);
    expect(await count("job_requirements", "job_description_id = $1 AND version = 2", [jobId])).toBe(2);
    expect(await count("job_requirements", "job_description_id = $1 AND version = 2 AND embedding IS NOT NULL", [jobId])).toBe(2);
    expect(await count("criterion_scores", "application_id = $1", [appId])).toBe(2);

    const job = (await listJobs(pool)).find((j) => j.id === jobId)!;
    expect(job).toMatchObject({ requirementsVersion: 2, applicants: 1, stale: 1, requirementCount: 2 });

    const shortlist = await getShortlist(pool, jobId, { detail: true });
    expect(shortlist).toMatchObject({ requirementsVersion: 2, staleCount: 1 });
    expect(shortlist.requirements.map((r) => r.label)).toEqual(["react", "Node.js"]);
    expect(shortlist.olderRequirements.map((r) => r.label)).toEqual(["React", "AWS"]);
    expect(shortlist.items[0]).toMatchObject({ stale: true, requirementsVersion: 1, mustTotal: 1 });
    expect(shortlist.items[0].criteria).toHaveLength(2);

    // Re-score picks this application, with its own resume.
    expect(await findStaleEntries(pool, jobId)).toEqual([
      { applicationId: appId, resumeId, fileName: `sha-ver-${n}.pdf`, fileSha256: `sha-ver-${n}` },
    ]);

    // What the worker does after judging on version 2.
    await pool.query("UPDATE applications SET requirements_version = 2 WHERE id = $1", [appId]);
    expect(await findStaleEntries(pool, jobId)).toEqual([]);
    expect((await getShortlist(pool, jobId)).staleCount).toBe(0);
  });

  it("archives a job that has applicants and hard-deletes one that has none, logging both", async () => {
    const n = ++seq;
    const withApplicants = await seedJob("Has applicants");
    const candidateId = await seedCandidate("Lee Tan", `lee${n}@example.com`);
    const resumeId = await seedResume(candidateId, `sha-job-${n}`);
    const { appId } = await seedApplication(candidateId, withApplicants, resumeId);
    const empty = await seedJob("Nobody applied");

    expect(await deleteJob(pool, withApplicants)).toEqual({ ok: true, action: "archived" });
    const archived = await one<{ status: string; archived_at: Date | null }>(
      "SELECT status, archived_at FROM job_descriptions WHERE id = $1",
      [withApplicants],
    );
    expect(archived.status).toBe("archived");
    expect(archived.archived_at).not.toBeNull();
    expect(await count("applications", "id = $1", [appId])).toBe(1);
    expect(await count("criterion_scores", "application_id = $1", [appId])).toBe(2);
    expect(await deleteJob(pool, withApplicants)).toEqual({ ok: true, action: "archived" });
    expect(await count("deletion_log", "entity_id = $1", [withApplicants])).toBe(1);

    expect(await deleteJob(pool, empty)).toEqual({ ok: true, action: "deleted" });
    expect(await count("job_descriptions", "id = $1", [empty])).toBe(0);
    expect(await count("job_requirements", "job_description_id = $1", [empty])).toBe(0);
    expect(await one("SELECT action, counts FROM deletion_log WHERE entity_id = $1", [empty])).toEqual({
      action: "deleted",
      counts: { applications: 0, requirements: 2 },
    });
    expect(await deleteJob(pool, empty)).toEqual({ ok: false, reason: "not_found" });

    // Restoring: choosing a status on an archived job clears archived_at.
    expect(await updateJob(pool, withApplicants, { status: "open" })).toMatchObject({ ok: true });
    expect(
      await one("SELECT status, archived_at FROM job_descriptions WHERE id = $1", [withApplicants]),
    ).toEqual({ status: "open", archived_at: null });
  });

  it("rejects a status outside open, closed, archived", async () => {
    const jobId = await seedJob("Bad status");
    await expect(pool.query("UPDATE job_descriptions SET status = 'deleted' WHERE id = $1", [jobId])).rejects.toThrow(
      /job_descriptions_status_check/,
    );
  });
});
