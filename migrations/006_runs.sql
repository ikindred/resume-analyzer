-- ResumeIQ v2, Phase 4: screening pipeline. Additive only (docs/v2/PLAN.md §2, §4).
-- run_files holds an upload until the worker has processed it: a queued pg-boss job cannot carry
-- file bytes. `content` is set to NULL as soon as the file is done or failed (RA 10173: do not keep
-- applicant files longer than needed). screening_runs / applications already have every other column.

CREATE TABLE IF NOT EXISTS run_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES screening_runs(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  file_sha256 text NOT NULL,
  content bytea,                             -- NULL once processed
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
  error text,
  application_id uuid REFERENCES applications(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS run_files_run_id_idx ON run_files (run_id);
