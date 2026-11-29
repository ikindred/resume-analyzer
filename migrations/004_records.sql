-- ResumeIQ v2, Phase 2: applicant records. Additive only (docs/v2/PLAN.md §2).
-- Depends on 003 (screening_runs). saved_candidates is kept until the backfill is verified.
-- Deviations from the plan:
--   resumes.legacy            flags rows created by the saved_candidates backfill
--   resumes.candidate_id      NOT NULL: an orphan resume would survive a purge holding raw_text
--   applications.resume_id    ON DELETE SET NULL
--   extra indexes             retention purge, name+phone fallback, shortlist ordering

CREATE TABLE IF NOT EXISTS candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text,
  email text,
  email_hash text UNIQUE,                    -- sha256(lower(trim(email)))
  phone text,
  location text,
  consent_at timestamptz,                    -- NULL for legacy rows (no consent recorded)
  retain_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS candidates_retain_until_idx ON candidates (retain_until);
CREATE INDEX IF NOT EXISTS candidates_name_phone_idx
  ON candidates ((lower(btrim(full_name))), (regexp_replace(phone, '\D', '', 'g')));

CREATE TABLE IF NOT EXISTS resumes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  file_sha256 text NOT NULL UNIQUE,          -- 'legacy:<saved_candidates.id>' for backfilled rows
  raw_text text NOT NULL,
  ocr boolean NOT NULL DEFAULT false,
  legacy boolean NOT NULL DEFAULT false,
  extracted jsonb NOT NULL,                  -- resume body WITHOUT contactInfo (contact lives on candidates)
  facts jsonb NOT NULL,                      -- computeFacts() output
  embedding_model text,                      -- null until indexed (Phase 3)
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS resumes_candidate_id_idx ON resumes (candidate_id);

CREATE TABLE IF NOT EXISTS applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  job_description_id uuid NOT NULL REFERENCES job_descriptions(id) ON DELETE CASCADE,
  resume_id uuid REFERENCES resumes(id) ON DELETE SET NULL,
  run_id uuid REFERENCES screening_runs(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'upload',     -- upload | talent_pool
  status text NOT NULL DEFAULT 'screened',   -- screened | shortlisted | interview | offer | rejected
  rank_score real,
  gated boolean NOT NULL DEFAULT false,
  summary jsonb,                             -- strengths / concerns (narrative)
  recruiter_rating smallint CHECK (recruiter_rating BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, job_description_id)
);

CREATE INDEX IF NOT EXISTS applications_job_rank_idx
  ON applications (job_description_id, rank_score DESC);

ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS location text;
