-- ResumeIQ v2, Phase 6: talent pool + grounded interview questions. Additive only (docs/v2/PLAN.md §2, §4).
-- interview_questions was planned as "006_interview" but 006 became the runs migration, so it lands here.
-- run_files.resume_id: a pool candidate added to a job reuses a stored resume (and its chunks), so the
-- run file has no bytes (`content` stays NULL) and points at the resume instead.

CREATE TABLE IF NOT EXISTS interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requirement_id uuid REFERENCES job_requirements(id) ON DELETE SET NULL,
  ordinal int NOT NULL DEFAULT 0,            -- display order inside one generated set
  topic text NOT NULL,
  question text NOT NULL,
  why text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS interview_questions_application_idx
  ON interview_questions (application_id, ordinal);

ALTER TABLE run_files
  ADD COLUMN IF NOT EXISTS resume_id uuid REFERENCES resumes(id) ON DELETE SET NULL;
