/**
 * Phase 2 acceptance criteria against a real Postgres. Skipped unless TEST_DATABASE_URL is set.
 * Everything runs in a throwaway schema (created and dropped here), so it never touches real tables.
 *   TEST_DATABASE_URL=postgres://... npx vitest run tests/recordsDb.integration.test.ts
 */
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderMigration } from "../scripts/renderMigration.mjs";
import { backfillLegacy } from "@/lib/records/backfill";
import { upsertApplication, updateApplication } from "@/lib/records/applications";
import { upsertCandidate } from "@/lib/records/candidates";
import { createResume, findResumeBySha } from "@/lib/records/resumes";
import { purgeExpired } from "@/lib/records/purge";

const url = process.env.TEST_DATABASE_URL;
const schema = `records_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const facts = { totalYears: 1, companyCount: 1, gaps: [], longestGapMonths: null };

describe.skipIf(!url)("applicant records (real Postgres)", () => {
  let admin: Pool;
  let pool: Pool;

  const count = async (table: string) =>
    Number((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

  const newJob = async (title: string) =>
    (
      await pool.query<{ id: string }>(
        "INSERT INTO job_descriptions (title, jd_text, criteria) VALUES ($1, 'jd', '{}') RETURNING id",
        [title],
      )
    ).rows[0].id;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema},public` });

    const dir = path.join(process.cwd(), "migrations");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      await pool.query(renderMigration(fs.readFileSync(path.join(dir, file), "utf8"), process.env));
    }
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  it("uploading the same file twice creates one resume row", async () => {
    const candidate = await upsertCandidate(pool, {
      fullName: "Jane Doe",
      email: "jane@example.com",
      phone: "",
      location: "",
      consentAt: new Date(),
      retainUntil: "2099-01-01",
    });
    const input = {
      candidateId: candidate.id,
      fileName: "jane.pdf",
      fileSha256: "sha-same-file",
      rawText: "text",
      ocr: false,
      extracted: {},
      facts,
    };

    const first = await createResume(pool, input);
    const second = await createResume(pool, { ...input, fileName: "jane-again.pdf" });

    expect(first.created).toBe(true);
    expect(second).toMatchObject({ id: first.id, created: false });
    expect(await findResumeBySha(pool, "sha-same-file")).toMatchObject({ id: first.id });
    expect((await pool.query("SELECT id FROM resumes WHERE file_sha256 = 'sha-same-file'")).rowCount).toBe(1);
  });

  it("the same person applying to two jobs is one candidate and two applications", async () => {
    const before = await count("candidates");
    const a = await upsertCandidate(pool, {
      fullName: "Sam Reyes",
      email: "Sam@Example.com",
      phone: "",
      location: "",
      consentAt: new Date(),
      retainUntil: "2099-01-01",
    });
    const b = await upsertCandidate(pool, {
      fullName: "Sam Reyes",
      email: " sam@example.com ",
      phone: "0917 123 4567",
      location: "Cebu",
      consentAt: new Date(),
      retainUntil: "2099-06-01",
    });
    expect(b).toMatchObject({ id: a.id, created: false });
    expect(await count("candidates")).toBe(before + 1);

    const jobA = await newJob("Job A");
    const jobB = await newJob("Job B");
    const app1 = await upsertApplication(pool, {
      candidateId: a.id, jobDescriptionId: jobA, resumeId: null, rankScore: 70, summary: null,
    });
    await upsertApplication(pool, {
      candidateId: a.id, jobDescriptionId: jobB, resumeId: null, rankScore: 60, summary: null,
    });
    expect(
      (await pool.query("SELECT id FROM applications WHERE candidate_id = $1", [a.id])).rowCount,
    ).toBe(2);

    await updateApplication(pool, app1.id, { status: "shortlisted", recruiterRating: 5 });
    await upsertApplication(pool, {
      candidateId: a.id, jobDescriptionId: jobA, resumeId: null, rankScore: 95, summary: null,
    });
    const row = (await pool.query("SELECT status, recruiter_rating, rank_score FROM applications WHERE id = $1", [app1.id])).rows[0];
    expect(row).toMatchObject({ status: "shortlisted", recruiter_rating: 5, rank_score: 95 });

    const merged = (await pool.query("SELECT phone, location, retain_until::text AS retain_until FROM candidates WHERE id = $1", [a.id])).rows[0];
    expect(merged).toMatchObject({ phone: "0917 123 4567", location: "Cebu", retain_until: "2099-06-01" });
  });

  it("purge removes expired candidates with their resumes and applications, keeps the rest", async () => {
    const expired = await upsertCandidate(pool, {
      fullName: "Old Timer", email: "old@example.com", phone: "", location: "",
      consentAt: new Date(), retainUntil: "2020-01-01",
    });
    const noDate = await upsertCandidate(pool, {
      fullName: "No Date", email: "nodate@example.com", phone: "", location: "",
      consentAt: null, retainUntil: null,
    });
    await createResume(pool, {
      candidateId: expired.id, fileName: "old.pdf", fileSha256: "sha-old", rawText: "t",
      ocr: false, extracted: {}, facts,
    });
    await upsertApplication(pool, {
      candidateId: expired.id, jobDescriptionId: await newJob("Job C"), resumeId: null,
      rankScore: 1, summary: null,
    });

    const dry = await purgeExpired(pool, "2026-11-29", { dryRun: true });
    expect(dry.candidates).toBeGreaterThanOrEqual(1);
    expect((await pool.query("SELECT 1 FROM candidates WHERE id = $1", [expired.id])).rowCount).toBe(1);

    await purgeExpired(pool, "2026-11-29");

    expect((await pool.query("SELECT 1 FROM candidates WHERE id = $1", [expired.id])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM resumes WHERE file_sha256 = 'sha-old'")).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM applications WHERE candidate_id = $1", [expired.id])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM candidates WHERE id = $1", [noDate.id])).rowCount).toBe(1);
  });

  it("backfill copies saved_candidates once and leaves the legacy rows alone", async () => {
    const jobId = await newJob("Legacy job");
    await pool.query(
      "INSERT INTO saved_candidates (job_description_id, file_name, rank, rank_score, analysis) VALUES ($1, 'legacy.pdf', 1, 77, $2)",
      [jobId, { candidateName: "Legacy Person", contactInfo: { email: "", phone: "", location: "" }, experience: [], skills: ["SQL"] }],
    );

    const first = await backfillLegacy(pool);
    const second = await backfillLegacy(pool);

    expect(first).toMatchObject({ scanned: 1, resumes: 1, applications: 1, failed: 0 });
    expect(second.scanned).toBe(0);
    expect((await pool.query("SELECT 1 FROM resumes WHERE legacy = true")).rowCount).toBe(1);
    expect(await count("saved_candidates")).toBe(1);
  });
});
