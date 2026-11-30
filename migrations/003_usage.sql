-- ResumeIQ v2, Phase 1: LLM usage ledger. Additive only (docs/v2/PLAN.md §2).
-- Deviation from the plan: cache_write_per_mtok_usd / cache_write_input_tokens are added
-- because Anthropic bills cache writes at 1.25x input; without them cost is understated.

CREATE TABLE IF NOT EXISTS model_pricing (
  model text NOT NULL,
  effective_from date NOT NULL,
  input_per_mtok_usd numeric(10,4) NOT NULL,
  output_per_mtok_usd numeric(10,4) NOT NULL,
  cached_input_per_mtok_usd numeric(10,4),
  cache_write_per_mtok_usd numeric(10,4),
  PRIMARY KEY (model, effective_from)
);

CREATE TABLE IF NOT EXISTS screening_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_description_id uuid REFERENCES job_descriptions(id) ON DELETE SET NULL,
  provider text NOT NULL,                    -- 'openai' | 'anthropic'
  extract_model text NOT NULL,
  judge_model text NOT NULL,
  embedding_model text NOT NULL,
  status text NOT NULL DEFAULT 'queued',     -- queued | running | done | failed
  total int NOT NULL DEFAULT 0,
  completed int NOT NULL DEFAULT 0,
  failed int NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- input_tokens is the TOTAL prompt size (includes cached_input_tokens and cache_write_input_tokens).
CREATE TABLE IF NOT EXISTS llm_usage (
  id bigserial PRIMARY KEY,
  run_id uuid REFERENCES screening_runs(id) ON DELETE CASCADE,
  application_id uuid,
  operation text NOT NULL,   -- extract | judge | summary | questions | criteria | embed | ocr | name_vision
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cached_input_tokens int NOT NULL DEFAULT 0,
  cache_write_input_tokens int NOT NULL DEFAULT 0,
  cost_usd numeric(12,6),    -- NULL when model_pricing has no row for the model
  latency_ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS llm_usage_run_id_idx ON llm_usage (run_id);
CREATE INDEX IF NOT EXISTS llm_usage_created_at_idx ON llm_usage (created_at);

-- Standard-tier USD per 1M tokens, read from the providers' pricing pages on 2026-11-29:
--   https://platform.claude.com/docs/en/about-claude/pricing
--   https://developers.openai.com/api/docs/pricing
-- Claude Haiku 5.5 is priced higher for prompts over 100K tokens (0.50 / 0.05 / 0.625 / 2.50);
-- resume prompts are far below that, so only the <=100K row is stored.
-- Price changes: insert a new row with a later effective_from; never edit these rows.
INSERT INTO model_pricing
  (model, effective_from, input_per_mtok_usd, output_per_mtok_usd, cached_input_per_mtok_usd, cache_write_per_mtok_usd)
VALUES
  ('claude-sonnet-5-5', '2026-11-29',  2.0000, 10.0000, 0.1000, 2.5000),
  ('claude-haiku-5-5',  '2026-11-29',  0.1000,  0.5000, 0.0100, 0.1250),
  ('claude-opus-5-5',   '2026-11-29',  4.0000, 20.0000, 0.2000, 5.0000),
  ('gpt-4o-mini',       '2026-11-29',  0.1500,  0.6000, 0.0750, NULL),
  ('gpt-4o',            '2026-11-29',  2.5000, 10.0000, 1.2500, NULL)
ON CONFLICT (model, effective_from) DO NOTHING;
