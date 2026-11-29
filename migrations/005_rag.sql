-- ResumeIQ v2, Phase 3: RAG ingest. Additive only (docs/v2/PLAN.md §2).
-- __EMBEDDING_DIM__ is replaced by scripts/renderMigration.mjs with EMBEDDING_DIM (default 1536).
-- Changing the dimension later needs a NEW migration (recreate the vector columns) plus `npm run reindex`.
-- Deviations from the plan:
--   resume_chunks.section     CHECK list (adds 'raw' for the sparse-extraction fallback chunk)
--   resume_chunks.ordinal     global 1-based document order; UNIQUE (resume_id, ordinal)
--   model_pricing             text-embedding-3-small row (input only)

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS resume_chunks (
  id bigserial PRIMARY KEY,
  resume_id uuid NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
  section text NOT NULL CHECK (section IN
    ('summary', 'experience', 'project', 'skills', 'education', 'cert', 'training', 'raw')),
  ordinal int NOT NULL,
  content text NOT NULL,
  meta jsonb,                                -- { tag, company, title, start, end, part }
  embedding vector(__EMBEDDING_DIM__) NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  UNIQUE (resume_id, ordinal)
);

CREATE INDEX IF NOT EXISTS resume_chunks_embedding_idx
  ON resume_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS resume_chunks_tsv_idx ON resume_chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS resume_chunks_resume_id_idx ON resume_chunks (resume_id);

CREATE TABLE IF NOT EXISTS job_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_description_id uuid NOT NULL REFERENCES job_descriptions(id) ON DELETE CASCADE,
  ordinal int NOT NULL,
  label text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('must', 'nice', 'soft', 'achievement', 'school', 'yoe')),
  weight real NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 5),
  min_value real,                            -- kind = 'yoe' (judged in code, not by the LLM)
  embedding vector(__EMBEDDING_DIM__)        -- NULL for yoe, or until embedded
);

CREATE INDEX IF NOT EXISTS job_requirements_job_idx ON job_requirements (job_description_id, ordinal);

CREATE TABLE IF NOT EXISTS criterion_scores (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requirement_id uuid NOT NULL REFERENCES job_requirements(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  confidence real,
  evidence_chunk_ids bigint[] NOT NULL DEFAULT '{}',
  rationale text,
  PRIMARY KEY (application_id, requirement_id)
);

-- Fail loudly when a pre-existing table has a different vector size than EMBEDDING_DIM
-- (pgvector keeps the dimension in atttypmod).
DO $$
DECLARE
  expected int := __EMBEDDING_DIM__;
  bad text;
BEGIN
  SELECT string_agg(c.relname || '.' || a.attname || '=' || a.atttypmod, ', ') INTO bad
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
   WHERE c.relname IN ('resume_chunks', 'job_requirements')
     AND a.attname = 'embedding'
     AND NOT a.attisdropped
     AND a.atttypmod <> expected;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'EMBEDDING_DIM mismatch: expected vector(%), found %', expected, bad;
  END IF;
END $$;

-- Standard USD per 1M tokens, from the OpenAI pricing page (embeddings bill input only).
-- Price changes: insert a new row with a later effective_from; never edit this one.
INSERT INTO model_pricing
  (model, effective_from, input_per_mtok_usd, output_per_mtok_usd, cached_input_per_mtok_usd, cache_write_per_mtok_usd)
VALUES
  ('text-embedding-3-small', '2026-11-29', 0.0200, 0.0000, NULL, NULL)
ON CONFLICT (model, effective_from) DO NOTHING;
