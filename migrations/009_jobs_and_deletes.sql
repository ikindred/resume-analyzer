-- ResumeIQ v2.1: Jobs module (requirements versioning, archive) + delete flows. Additive only (docs/v2/PLAN.md §7.1).
-- job_requirements rows are never overwritten: an edit writes a new `version`; old rows stay because
-- old criterion_scores still reference them until the application is re-scored.

ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS requirements_version int NOT NULL DEFAULT 1;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  -- Scoped to this table: constraint names are only unique per table, not per database.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'job_descriptions_status_check' AND conrelid = 'job_descriptions'::regclass
  ) THEN
    ALTER TABLE job_descriptions
      ADD CONSTRAINT job_descriptions_status_check CHECK (status IN ('open', 'closed', 'archived'));
  END IF;
END $$;

ALTER TABLE job_requirements ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS job_requirements_job_version_idx
  ON job_requirements (job_description_id, version);

-- NULL = scored before versioning; readers treat it as 1.
ALTER TABLE applications ADD COLUMN IF NOT EXISTS requirements_version int;
ALTER TABLE screening_runs ADD COLUMN IF NOT EXISTS requirements_version int;
UPDATE applications SET requirements_version = 1 WHERE requirements_version IS NULL;
UPDATE screening_runs SET requirements_version = 1 WHERE requirements_version IS NULL;

-- No names, emails or resume text: hashes, ids and counts only.
CREATE TABLE IF NOT EXISTS deletion_log (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('candidate', 'resume', 'job')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('deleted', 'archived')),
  file_sha256 text,            -- resumes only
  reason text,                 -- fixed codes, never free text
  counts jsonb,                -- { resumes, chunks, applications, scores, questions, ... }
  created_at timestamptz NOT NULL DEFAULT now()
);
