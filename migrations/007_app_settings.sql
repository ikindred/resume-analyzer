-- ResumeIQ v2, Phase 5: recruiter-editable settings. Additive only (docs/v2/PLAN.md §2).
-- Resolution order for every setting: this table, then the matching env var, then the built-in default.
-- Keys (validated in lib/schemas/settings.ts): default_provider, default_extract_model,
-- default_judge_model, retention_months, usd_to_php. Embedding model and dimension stay env-only:
-- changing them needs a migration plus `npm run reindex`.

CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
