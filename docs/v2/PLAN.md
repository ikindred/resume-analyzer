# ResumeIQ v2 — Build Plan

> Feed this file to Claude Code one phase at a time. Each phase ends green: `npm run typecheck && npm run lint && npm test` pass, and the phase's acceptance criteria are met.
> UI reference: `docs/v2/design/` (exported from the Claude Design canvas — see its README for tokens and screen → route mapping).
> Process flow: `docs/v2/FLOW.md` (the three modules and what happens under the hood).

---

## 0. Why v2

v1 ranks by sorting independent LLM opinions: each resume gets two GPT calls (extract + screen) and a 1–10 `fitScore` that no other candidate was judged against. Scores aren't comparable, evidence isn't auditable, nothing is persisted as an applicant record, and only OpenAI is supported.

v2 goals:

1. **Evidence-grounded ranking (RAG).** Resumes are chunked and embedded; each job requirement is judged separately against retrieved chunks, with cited chunk IDs. The final score is computed in code from weighted ratings, and must-haves gate candidates.
2. **Applicant records.** Candidates, resumes, applications and pipeline status are persisted and deduped, with consent and retention (Data Privacy Act, RA 10173).
3. **Talent pool.** Hybrid (vector + keyword) search across every applicant ever screened, and matching of past applicants to a new job.
4. **Multi-provider.** OpenAI and Anthropic chat models behind one interface (LangChain), selectable per run.
5. **Token billing visibility.** Every model call is logged to a usage ledger with cost; there is cost per run, per candidate and per month.
6. **Grounded interview questions.** Generated from weak or low-confidence criteria plus the cited evidence.
7. **UI rebuild.** An app shell with a sidebar and five screens matching the design canvas.
8. **Three separate modules, each doing one job** (see `FLOW.md`):
   - **Jobs**: add, edit, delete (archive) jobs and their requirements. No resume uploads.
   - **Screen resumes**: pick an existing open job, upload, scan. No job creation.
   - **Talent pool**: search candidates, add to a job, and delete a candidate or a single wrong resume.

Non-goals for v2: auth or multi-tenant orgs, LangGraph/agents, email outreach, ATS integrations, a Next.js major upgrade.

---

## 1. Architecture

```
INGEST (per resume, once — dedup by sha256)
  upload → extractResumeText (unpdf / mammoth) → OCR fallback (vision) if image-only
        → structured extraction (LLM, zod schema)        → resumes.extracted
        → computeFacts() in code: YOE, gaps, companies   → resumes.facts
        → section-aware chunker (1 chunk per job/project/skills/edu/summary/cert)
        → embed (one embedding model per deployment)     → resume_chunks

JOB SETUP (per JD)
  JD text → extract criteria (LLM) → job_requirements rows (kind, label, weight) → embed each

SCREENING RUN (background job, per job × N candidates)
  for each candidate, for each requirement (p-limit 4):
     hybrid retrieve top-k chunks (pgvector + tsvector, RRF)
     → judge (LLM, structured): rating 1–5, confidence, cited chunk ids, rationale
  → computeRankScore() in code: weighted, must-have gate
  → summary (strengths/concerns) — narrative only, not in the math
  → applications + criterion_scores rows; run status → done

EVERY LLM / EMBEDDING CALL → llm_usage (tokens, cost_usd, latency, operation, run, application)
```

### Key decisions

| Decision | Choice | Why |
|---|---|---|
| LLM framework | **LangChain.js**, confined to `lib/llm/**` | One interface for OpenAI and Anthropic, `withStructuredOutput`, normalized `usage_metadata`, callbacks for the ledger. Nothing outside `lib/llm` imports `@langchain/*`. |
| Vector DB | **pgvector** in the existing Postgres | One datastore; hybrid search in one SQL query. |
| Vector store abstraction | **None**: raw SQL in `lib/rag/retrieve.ts` | Our schema (section metadata, cited IDs, RRF) is more specific than the generic LangChain `PGVectorStore` table. |
| Embeddings | Deployment-level setting, **independent of the chat provider**. Default `text-embedding-3-small` (1536d). Optional Voyage `voyage-3.5` (1024d). | Anthropic has no embeddings API. The vector column dimension is fixed, so switching embedding models means a migration plus `npm run reindex`. |
| Validation | **zod** schemas shared by the LLM output and API inputs | Replaces the hand-written validators in `analyzeResume.ts`. |
| Background work | **pg-boss** (Postgres-backed queue) + `npm run worker` | A 50-resume × 8-criteria run (~400 judge calls) won't fit in an HTTP request. No Redis needed. The UI polls run status. |
| Concurrency | `p-limit(4)` inside the worker | Rate-limit friendly for both providers. |
| Scoring | Deterministic TS | Reproducible order; the LLM `fitScore` is removed from the math. |
| Prompt caching | Anthropic `cache_control` on the judge system prompt + calibration anchors | Identical across hundreds of calls per run; the saving shows in `llm_usage.cached_input_tokens`. |
| Tracing | LangSmith (env-toggled) **or** self-hosted Langfuse | For debugging and evals only. `llm_usage` stays the billing source of truth. Prefer self-hosted if real applicant data flows through (DPA). |
| Tests | **vitest** | Pure functions (facts, scoring, chunker, RRF merge) get unit tests; LLM calls are mocked. |

### Target folder structure

```
app/
  (app)/layout.tsx                 # app shell: sidebar nav
  (app)/jobs/page.tsx              # Jobs list + editor panel: add / edit / delete (design: 05-jobs)
  (app)/jobs/[id]/page.tsx         # Job shortlist (design: 01)
  (app)/jobs/[id]/candidates/[appId]/page.tsx   # Candidate evidence (design: 02)
  (app)/screen/page.tsx            # Screen resumes: job picker + upload + model (design: 03)
  (app)/talent-pool/page.tsx       # Talent pool search + delete dialog (design: 04)
  (app)/settings/page.tsx          # providers, models, pricing, retention
  api/jobs  api/jobs/[id]  api/runs  api/runs/[id]  api/candidates/[id]  api/resumes/[id]
  api/applications/[id]  api/talent-pool/search  api/usage
lib/
  llm/        models.ts embeddings.ts structured.ts usageTracker.ts pricing.ts providers.ts
  rag/        chunker.ts embedResume.ts retrieve.ts
  screening/  extract.ts judge.ts summarize.ts questions.ts runScreening.ts
  scoring/    facts.ts rankScore.ts
  records/    jobs.ts candidates.ts resumes.ts applications.ts deletion.ts
  schemas/    zod schemas (extraction, judge, criteria, api bodies)
  queue/      boss.ts jobs.ts
  db.ts  extractResumeText.ts  transcribeScannedPdfVision.ts  candidateNameResolution.ts
scripts/      migrate.mjs  seed.mjs  worker.ts  reindex.ts  eval.ts
migrations/   003_… 004_… 005_… 006_…
tests/        *.test.ts
```

---

## 2. Data model

Migrations are **additive**. Don't drop v1 tables until Phase 2's backfill is verified.

> **Status:** Phases 0–6 are implemented (migrations 003–008 applied, numbering differs from the sketch below). The module split, requirements versioning and delete flows were added to this plan afterwards and are **built in §7 (v2.1) via migration 009**. Where §2 or Phase 2 describe those columns/tables inside 004/005, §7 is authoritative.

```sql
-- 003_usage.sql
CREATE TABLE model_pricing (
  model text NOT NULL,
  effective_from date NOT NULL,
  input_per_mtok_usd numeric(10,4) NOT NULL,
  output_per_mtok_usd numeric(10,4) NOT NULL,
  cached_input_per_mtok_usd numeric(10,4),
  PRIMARY KEY (model, effective_from)
);
CREATE TABLE screening_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_description_id uuid REFERENCES job_descriptions(id) ON DELETE SET NULL,
  provider text NOT NULL,                    -- 'openai' | 'anthropic'
  extract_model text NOT NULL,
  judge_model text NOT NULL,
  embedding_model text NOT NULL,
  requirements_version int,                  -- snapshot of the job's version at run time
  status text NOT NULL DEFAULT 'queued',     -- queued | running | done | failed
  total int NOT NULL DEFAULT 0, completed int NOT NULL DEFAULT 0, failed int NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz, finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE llm_usage (
  id bigserial PRIMARY KEY,
  run_id uuid REFERENCES screening_runs(id) ON DELETE CASCADE,
  application_id uuid,
  operation text NOT NULL,   -- extract | judge | summary | questions | criteria | embed | ocr
  provider text NOT NULL, model text NOT NULL,
  input_tokens int NOT NULL DEFAULT 0, output_tokens int NOT NULL DEFAULT 0,
  cached_input_tokens int NOT NULL DEFAULT 0,
  cost_usd numeric(12,6), latency_ms int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON llm_usage (run_id);
CREATE INDEX ON llm_usage (created_at);

-- 004_records.sql
CREATE TABLE candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text,
  email text, email_hash text UNIQUE,        -- sha256(lower(trim(email)))
  phone text, location text,
  consent_at timestamptz, retain_until date,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE resumes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid REFERENCES candidates(id) ON DELETE CASCADE,
  file_name text NOT NULL, file_sha256 text NOT NULL UNIQUE,
  raw_text text NOT NULL, ocr boolean NOT NULL DEFAULT false,
  extracted jsonb NOT NULL, facts jsonb NOT NULL,
  embedding_model text,                      -- null until indexed
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id uuid NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  job_description_id uuid NOT NULL REFERENCES job_descriptions(id) ON DELETE CASCADE,
  resume_id uuid REFERENCES resumes(id),
  run_id uuid REFERENCES screening_runs(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'upload',     -- upload | talent_pool
  status text NOT NULL DEFAULT 'screened',   -- screened | shortlisted | interview | offer | rejected
  rank_score real, gated boolean NOT NULL DEFAULT false,
  summary jsonb,                              -- strengths / concerns (narrative)
  recruiter_rating smallint CHECK (recruiter_rating BETWEEN 1 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (candidate_id, job_description_id)
);
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open'; -- open | closed | archived
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS requirements_version int NOT NULL DEFAULT 1;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Requirements live with the Jobs module (moved here from 005; embedding column added in 005)
CREATE TABLE job_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_description_id uuid NOT NULL REFERENCES job_descriptions(id) ON DELETE CASCADE,
  version int NOT NULL,        -- = job_descriptions.requirements_version when written
  ordinal int NOT NULL,
  label text NOT NULL,
  kind text NOT NULL,          -- must | nice | soft | achievement | school | yoe
  weight real NOT NULL DEFAULT 1 CHECK (weight BETWEEN 1 AND 5),
  min_value real               -- for kind = 'yoe' (judged in code, not by LLM)
);
CREATE INDEX ON job_requirements (job_description_id, version);

ALTER TABLE applications ADD COLUMN requirements_version int;   -- version it was scored against; < job's = stale

CREATE TABLE deletion_log (
  id bigserial PRIMARY KEY,
  entity text NOT NULL,        -- candidate | resume | job
  entity_id uuid NOT NULL,
  file_sha256 text,            -- for resumes; no names, emails or text
  reason text,
  counts jsonb,                -- { resumes, chunks, applications, scores }
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 005_rag.sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE resume_chunks (
  id bigserial PRIMARY KEY,
  resume_id uuid NOT NULL REFERENCES resumes(id) ON DELETE CASCADE,
  section text NOT NULL,       -- summary | experience | project | skills | education | cert | training
  ordinal int NOT NULL,        -- e.g. exp-1, exp-2 for display tags
  content text NOT NULL,
  meta jsonb,                  -- { company, title, start, end }
  embedding vector(1536) NOT NULL,   -- dimension = EMBEDDING_DIM; change via migration + reindex
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX ON resume_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX ON resume_chunks USING gin (tsv);
CREATE INDEX ON resume_chunks (resume_id);

ALTER TABLE job_requirements ADD COLUMN embedding vector(1536);
CREATE TABLE criterion_scores (
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requirement_id uuid NOT NULL REFERENCES job_requirements(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  confidence real,
  evidence_chunk_ids bigint[] NOT NULL DEFAULT '{}',
  rationale text,
  PRIMARY KEY (application_id, requirement_id)
);

-- 006_interview.sql
CREATE TABLE interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  requirement_id uuid REFERENCES job_requirements(id) ON DELETE SET NULL,
  topic text NOT NULL, question text NOT NULL, why text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

Note: `scripts/migrate.mjs` must run each file in a transaction **except** `CREATE EXTENSION` if the host requires it outside one. Check the managed Postgres host supports `vector` (Supabase, Neon, RDS and Railway all do).

---

## 3. Environment

```bash
DATABASE_URL=
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
VOYAGE_API_KEY=                 # only if EMBEDDING_PROVIDER=voyage
EMBEDDING_PROVIDER=openai       # openai | voyage
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_DIM=1536
DEFAULT_PROVIDER=anthropic
DEFAULT_EXTRACT_MODEL=claude-haiku-5-5
DEFAULT_JUDGE_MODEL=claude-sonnet-5-5
SCREENING_CONCURRENCY=4
RETENTION_MONTHS=12
USD_TO_PHP=                     # display only; costs stored in USD
LANGSMITH_TRACING=false
LANGSMITH_API_KEY=
LANGSMITH_PROJECT=resumeiq-v2
```

The model allowlist lives in `lib/llm/providers.ts` (replaces `lib/analyzeModels.ts`):

```ts
export const PROVIDERS = {
  anthropic: { label: "Anthropic", models: [
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Best balance for judging", tag: "Recommended" },
    { id: "claude-haiku-5-5",  label: "Claude Haiku 5.5",  note: "Fastest, lowest cost",    tag: "Fast" },
    { id: "claude-opus-5-5",   label: "Claude Opus 5.5",   note: "Hardest calls, final rerank", tag: "Quality" },
  ]},
  openai: { label: "OpenAI", models: [
    { id: "gpt-4o-mini", label: "GPT-4o mini", note: "Fast, lower cost", tag: "Fast" },
    { id: "gpt-4o",      label: "GPT-4o",      note: "Higher quality",   tag: "Quality" },
  ]},
} as const;
```

---

## 4. Phases

### Phase 0 — Fixes and foundations

Small, safe changes to v1 before the restructure.

- Add `typecheck` (`tsc --noEmit`) and `test` (vitest) scripts; set up vitest with the `@/` alias.
- `/api/rank`: use `preserveEmptyPdfForOcr` + `transcribeScannedPdfVision`, the same as `/api/analyze`. Pull the shared upload → text logic into `lib/ingest/readResume.ts` and use it in both routes.
- `/api/rank`: replace the serial `for` loop with `p-limit(SCREENING_CONCURRENCY)`; raise `MAX_FILES` to 25.
- `lib/scoring/facts.ts`: `computeFacts(experience)` → `{ totalYears, companyCount, gaps: [{after, months}], longestGapMonths }`. It parses the free-text `duration` ("Jan 2020 – Present", "2019-2021", "Mar 2018 to Aug 2019"), treats overlapping roles as one span (they aren't double-counted), and returns `null` fields when a date can't be parsed. Unit-test ≥ 12 date formats.
- Remove `minAge`/`maxAge` from `HrCriteria`, the criteria form, the extract-criteria prompt and the screening prompt. The extract-criteria prompt must drop sex, civil status, religion and other protected traits. Keep old saved JSON parseable (ignore those keys).
- Add an `.env.example` with the variables from §3.

**Acceptance:** a scanned PDF ranks in batch; 10 resumes rank in roughly a quarter of the previous wall time; `computeFacts` tests pass; age appears nowhere in the UI or prompts.

### Phase 1 — LLM provider layer (LangChain) + usage ledger

- Install `@langchain/core @langchain/openai @langchain/anthropic @langchain/community zod p-limit`.
- `lib/llm/models.ts`: `getChatModel(provider, model, opts?) → BaseChatModel` (temperature 0, maxRetries 2).
- `lib/llm/embeddings.ts`: `getEmbeddings()` from env (`OpenAIEmbeddings` | `VoyageEmbeddings`); `embedTexts(texts, ctx)` batches ≤ 96 and logs usage (embeddings don't fire chat callbacks, so it logs manually).
- `lib/llm/structured.ts`: `invokeStructured(schema, messages, ctx)` wraps `model.withStructuredOutput(schema, { includeRaw: true })`, retries once on a parse failure, and returns `{ data, usage }`.
- `lib/llm/usageTracker.ts`: a `BaseCallbackHandler` that, on `handleLLMEnd`, reads `message.usage_metadata` (input, output, `input_token_details.cache_read`), computes cost from `model_pricing` (latest `effective_from ≤ today`) and inserts into `llm_usage`. Ledger failures are logged and never break a screening.
- `lib/llm/pricing.ts` + seed: insert current prices for every allowlisted model. **Look up the current prices on the providers' pricing pages; do not invent them.** Missing price → `cost_usd = NULL` plus a console warning.
- Anthropic prompt caching: the static system prompt goes in a content block with `cache_control: { type: "ephemeral" }`.
- Port `analyzeResume` extraction, extract-criteria and interview questions onto `invokeStructured` with zod schemas in `lib/schemas/`. Delete the hand-written validators once they're covered.
- Route bodies accept `{ provider, model }`; validate against `PROVIDERS`.
- `GET /api/usage?runId=|from=&to=` → totals by operation, by model, by month.

**Acceptance:** the same resume analyzes with `provider=openai` and `provider=anthropic`; each call writes an `llm_usage` row with tokens and cost; there are no `@langchain/*` imports outside `lib/llm`; schema validation tests pass with mocked model output.

### Phase 2 — Applicant records, Jobs module API, delete flows

- Migrations 003 + 004.
- `lib/records/*`: `upsertCandidate` (dedupe by `email_hash`, falling back to normalized name + phone), `createResume` (dedupe by `file_sha256` — the same file is never re-extracted or re-embedded), `upsertApplication`.
- Stop redacting contact info before persistence. Redact at the API response layer only (list endpoints return masked email/phone; the candidate detail page shows it in full).
- Consent: the upload form has a required "Applicants agreed to data processing" checkbox → `consent_at`. `retain_until = now + RETENTION_MONTHS` (default 12). `npm run purge-expired` deletes expired candidates (cascade).
- `PATCH /api/applications/:id` → status, recruiter_rating.
- Backfill script: `saved_candidates` → candidates / resumes (raw_text unknown → `''`, flag `legacy`) / applications. Keep `saved_candidates` until it's verified. Also backfill `job_requirements` v1 from each `job_descriptions.criteria` JSON.
- Original files are **not** stored long-term: `run_files.content` is nulled once processed (RA 10173). "View resume" shows `resumes.raw_text`.

**Jobs module (API only; UI in Phase 5).** Jobs never accept resume uploads.
- `GET /api/jobs?status=open|closed|archived` → list with requirement counts and applicant counts.
- `POST /api/jobs` → create job + requirements v1 (transaction).
- `GET /api/jobs/:id` → job + current requirements.
- `PATCH /api/jobs/:id` → title, JD, location, status. If the requirements array changed: bump `requirements_version`, write the new rows with the new version, keep old rows (old scores still point at them).
- `DELETE /api/jobs/:id` → job has applications: set `status='archived'`, `archived_at=now()` (hidden from the Jobs list default tab and the screening picker; shortlist stays viewable). No applications: hard delete (cascades requirements). Both write `deletion_log`. Response says which happened.
- `POST /api/jobs/:id/extract-requirements { jobDescription }` → LLM extraction, returns rows; doesn't save (the editor saves).

**Delete flows (API only; UI in Phase 5).** Both run in one transaction via `lib/records/deletion.ts`.
- `DELETE /api/candidates/:id` → remove the candidate and cascade resumes, resume_chunks, applications, criterion_scores, interview_questions. Before the delete: `UPDATE llm_usage SET application_id = NULL` for their applications (billing history stays, no link to the person). After commit: remove their stored files. Write `deletion_log` with counts and file hashes only.
- `DELETE /api/resumes/:id` → for a wrong CV upload. Remove that resume, its chunks, and the applications/scores that used it; the candidate stays. If it was the candidate's last resume and they have no applications left, keep the candidate (the user can upload the right file) unless `?alsoCandidate=true`. Remove the stored file; write `deletion_log`.
- `GET /api/candidates/:id/delete-preview` → `{ name, resumes, applications, jobs[] }` for the confirm dialog.
- Deleting a resume that's shared by sha256 across candidates can't happen (sha256 is unique per resume row); document that a re-upload of a deleted file is treated as new.

**Acceptance:** uploading the same PDF twice creates one resume row; the same person applying to two jobs creates one candidate and two applications; expired records are purged by the script; deleting a job with applicants archives it and without applicants removes it; deleting a candidate leaves zero rows referencing them and keeps their `llm_usage` rows with `application_id` NULL; deleting one resume leaves the candidate; every delete writes one `deletion_log` row with no personal data.

### Phase 3 — RAG ingest

- Migration 005 (dimension from `EMBEDDING_DIM`; the migration fails loudly on a mismatch).
- `lib/rag/chunker.ts`: build chunks from the **structured extraction** (not raw text splitting): one chunk per experience entry (title + company + dates + all bullets, including `jobResponsibilityBlocks` and `projectsInclude`), one per standalone project, one per skills section, one for education, one for certs + trainings, one for the summary. Chunks over ~1,200 tokens split by bullet groups and keep the header line. Add the raw-text fallback chunk only when the extraction is sparse.
- `lib/rag/embedResume.ts`: chunk → `embedTexts` → insert `resume_chunks`; set `resumes.embedding_model`.
- `job_requirements` already exists (Phase 2). Now embed the labels: on job create/update, embed the rows of the new version; `scripts/reindex.ts` covers older versions.
- `scripts/reindex.ts`: re-embed every chunk and requirement (for an embedding model change).

**Acceptance:** an ingested resume produces 4–15 chunks with section metadata; re-running ingest on the same file is a no-op; chunker unit tests cover the v1 extraction fixtures.

### Phase 4 — RAG screening pipeline

- `lib/rag/retrieve.ts`: hybrid retrieval per (resume, requirement): vector top 20 + tsvector top 20, merged with RRF (k = 60), top 5 returned. Export the pure `rrfMerge()` for unit tests.

```sql
WITH vec AS (
  SELECT id, row_number() OVER (ORDER BY embedding <=> $2) r
  FROM resume_chunks WHERE resume_id = $1 ORDER BY embedding <=> $2 LIMIT 20),
kw AS (
  SELECT id, row_number() OVER (ORDER BY ts_rank(tsv, q) DESC) r
  FROM resume_chunks, plainto_tsquery('english', $3) q
  WHERE resume_id = $1 AND tsv @@ q LIMIT 20)
SELECT c.id, c.section, c.ordinal, c.content, c.meta,
       COALESCE(1.0/(60+vec.r),0) + COALESCE(1.0/(60+kw.r),0) AS rrf
FROM resume_chunks c
LEFT JOIN vec ON vec.id = c.id LEFT JOIN kw ON kw.id = c.id
WHERE c.id IN (SELECT id FROM vec UNION SELECT id FROM kw)
ORDER BY rrf DESC LIMIT $4;
```

- `lib/screening/judge.ts`: one structured call per requirement. Schema: `{ rating: 1..5, confidence: 0..1, chunkIds: number[], rationale: string (≤ 30 words) }`. Rules in the prompt: use ONLY the evidence; no supporting chunk → rating 1 with empty chunkIds; never infer from missing contrary evidence. After the call, **drop any chunkId not in the retrieved set**. `kind='yoe'` is judged in code from `facts.totalYears`; there's no LLM call.
- `lib/scoring/rankScore.ts`:

```ts
export function computeRankScore(scores: { rating: number; weight: number; kind: string }[]) {
  const gated = scores.some((s) => s.kind === "must" && s.rating <= 2);
  const wsum = scores.reduce((a, s) => a + s.weight, 0) || 1;
  const norm = scores.reduce((a, s) => a + ((s.rating - 1) / 4) * s.weight, 0) / wsum;
  return { score: Math.round(norm * 1000) / 10, gated };
}
// Ordering: non-gated first, then score desc, then must-have avg desc, then created_at asc.
```

- `lib/screening/summarize.ts`: one call per application → strengths/concerns that cite chunk tags. Narrative only.
- Queue: `lib/queue/boss.ts` (pg-boss on the same `DATABASE_URL`), `scripts/worker.ts`. `POST /api/runs { jobId, files[], provider, model, consent }` **requires an existing job with status `open`** (400 otherwise; screening never creates jobs). It records the job's current `requirements_version` on the run, creates a `screening_runs` row, ingests the uploads (Phase 2/3), enqueues `screen-application` jobs, and returns `runId`. Applications store the `requirements_version` they were scored against.
- `POST /api/jobs/:id/rescore` → for stale applications (scored against an older version): enqueue judge-only jobs against the current requirements; reuse chunks, no re-extraction or re-embedding. The worker processes jobs with `p-limit`, updates the counters, and marks the run `done`/`failed`.
- `GET /api/runs/:id` → status + progress; `GET /api/jobs/:id/shortlist` → ranked applications plus per-requirement must-have counts.
- Retire `/api/rank` and `/api/analyze` behind the new endpoints (keep single analyze as a convenience that creates a one-candidate run).

**Acceptance:** a 20-resume run completes in the background with progress visible; every `criterion_scores.evidence_chunk_ids` entry exists in `resume_chunks` for that resume; the same inputs give the same order across two runs (ratings may vary, the order computation is deterministic); `rankScore` and `rrfMerge` tests pass.

### Phase 5 — UI v2

Rebuild the UI to match `docs/v2/design/` (read its README first). Keep Tailwind; port the tokens:

```ts
// tailwind.config.ts → theme.extend
colors: {
  ink: { DEFAULT: "#0B1B2E", 800: "#16304D", 700: "#122842" },
  ground: "#F4F6F9", line: "#E3E8EF", muted: "#5B6B7F",
  accent: { DEFAULT: "#14B8A6", text: "#0F766E", soft: "#E6F7F4", deep: "#0B5A54" },
  gate: { DEFAULT: "#B45309", soft: "#FEF3E2" },
},
fontFamily: { sans: ["Inter", "system-ui"], display: ["Space Grotesk", "Inter"] },
```

- Load Inter + Space Grotesk with `next/font/google`; remove Geist.
- `app/(app)/layout.tsx`: a dark ink sidebar (Jobs, Talent pool, New screening, Settings, plus an active-model card) that stacks on mobile; content area `max-w-[1280px]`.
- Shared components in `components/ui/`: `Button`, `Chip`, `StatTile`, `ScoreBar`, `RatingDots`, `StatusPill`, `EvidenceQuote`, `ProviderToggle`, `ModelCard`, `Card`. Every interactive element is a real `<button>`/`<a>`/`<input>` with a ≥ 44px target and text contrast ≥ 4.5:1.
- **Job shortlist** (`/jobs/[id]`): stat tiles (screened, shortlisted, gated, run cost in ₱ from `/api/usage`), requirement chips with weights, ranked table (rank, name + title, score bar, must-haves met, YOE, source, status), tabs Passed gate / Gated, CSV export.
- **Candidate evidence** (`/jobs/[id]/candidates/[appId]`): score ring, status pills, actions (status changes), 1–5 recruiter rating, a criterion list where clicking a row shows the cited chunks as `EvidenceQuote` with section tags, a computed-facts card, a summary card, and interview questions with Regenerate.
- **Jobs** (`/jobs`, design 05): tabs Open / Closed / Archived; table (job, requirement counts, applicants, status, Edit / Delete); an editor panel for add and edit (title, location, status, JD → "Extract requirements", requirement rows with kind chip + weight stepper + add/remove, RA 10911 notice, "Requirements vN" label); a delete confirm that says **Archive job** when it has applicants and **Delete permanently** when it doesn't. After editing requirements of a screened job, the job page shows a "Scores are stale — Re-score" banner.
- **Screen resumes** (`/screen`, design 03): a job dropdown of open jobs only, with a "Manage jobs" link (no job fields on this screen); read-only requirement chips for the chosen job with "Edit in Jobs"; the upload dropzone; "also screen top 20 talent pool matches"; the DPA consent checkbox (required); provider toggle + model cards (from `PROVIDERS`), showing extract/judge/embedding models; a run summary card with an estimated judge-call count → `POST /api/runs` → redirect to the job page with a progress banner that polls `/api/runs/:id`.
- **Talent pool delete** (design 04): each result has "Delete…" → a dialog from `delete-preview` with two choices: **Delete resume** (wrong CV, keeps the candidate) and **Delete candidate** (everything, can't be undone). After a delete, remove the row and show a toast.
- **Settings**: default provider/models, a model pricing table (editable, adds a new `effective_from` row, never edits in place), retention months, the USD→PHP display rate.
- Keep the dark mode toggle, re-themed with the ink palette.
- Keep `lib/pdfReport.ts` working from the new data (criterion scores + evidence) as a "Download report" action on the candidate page.

**Acceptance:** all five design screens are implemented and linked; the screening screen has no way to create a job; works at 390px wide; Lighthouse accessibility ≥ 95 on each screen; no `any` in the new components.

### Phase 6 — Talent pool, calibration, grounded questions

- `POST /api/talent-pool/search { query, jobId?, filters }`: embed the query → hybrid search across all chunks → group by candidate (max RRF per candidate + count of matched chunks) → return the top 20 with the best-matching chunk as a snippet. Filters: skills (tsvector), min YOE (facts), status ≠ rejected, last screened within N months. Expired-retention records are excluded.
- "Match against job": use the job's must-have requirement embeddings as a multi-query, and give a candidate a high rank only when every must-have has at least one chunk above a threshold.
- "Add to job & screen": creates an application with `source='talent_pool'`, reuses the existing chunks (no re-ingest), and enqueues the judge only.
- Calibration anchors: when judging requirement R on job J, fetch up to 2 past `criterion_scores` for the same or a similar requirement (label embedding cosine > 0.85) whose application has a `recruiter_rating`, and include them as few-shot examples (evidence → rating). Off by default behind a `CALIBRATION=on` flag until there are ≥ 20 rated applications.
- Interview questions: pick the requirements with rating ≤ 3 or confidence < 0.6 → pass their label, rationale and cited chunks → 6–10 questions with `{ topic, question, why }`, where `why` references the criterion. Store them in `interview_questions`. Forbidden topics in the prompt: age, family, religion, health, civil status.

**Acceptance:** a free-text pool search returns candidates with a cited snippet; adding a pool candidate to a job screens without new embedding calls (verified in `llm_usage`); each interview question links to a requirement.

### Phase 7 — Evals and tracing

- LangSmith (or Langfuse) tracing toggled by env; tag runs with `runId` and `operation`.
- `scripts/eval.ts`: given a fixture set (≥ 30 resumes + 1 JD + a human-ranked order in `evals/fixtures/*.json`), run the pipeline and report NDCG@10, Spearman ρ against the human order, average cost per resume, and p95 latency. Write the results to `evals/results/<date>-<provider>-<model>.json`.
- Compare `claude-sonnet-5-5` vs `gpt-4o-mini` vs `claude-haiku-5-5` as the judge; record the decision in `docs/v2/DECISIONS.md`.

**Acceptance:** `npm run eval` produces a report; the default judge model is chosen from the data.

---

## 5. Working rules for Claude Code

- Do **one phase per session**. Start in plan mode, show the file-level plan, wait for "go", then implement.
- Never edit `.env.local`. Add new variables to `.env.example` only.
- Migrations are new numbered files. Never edit an applied migration.
- `@langchain/*` imports are allowed only in `lib/llm/**`.
- Every LLM output passes through a zod schema. Every model call goes through `lib/llm` so it hits the usage ledger.
- Pure logic (facts, scoring, chunker, RRF, pricing math) gets unit tests. LLM calls are mocked in tests.
- Finish each phase with `npm run typecheck && npm run lint && npm test`, then give a short summary of what changed, what's deferred and any follow-ups.
- Don't invent model prices or model IDs. Use `lib/llm/providers.ts` and look prices up.

---

## 6. Kickoff prompts

Paste one per session.

**Phase 0**
```
Read CLAUDE.md and docs/v2/PLAN.md. We're doing Phase 0 only (Fixes and foundations).
Explore the current code (app/api/rank, app/api/analyze, lib/extractResumeText.ts, lib/hrCriteria.ts,
lib/analyzeResume.ts, components/HrCriteriaForm.tsx), then show me a file-by-file plan in plan mode.
Wait for my "go" before editing. Finish with typecheck, lint, test.
```

**Phase 1**
```
Phase 1 of docs/v2/PLAN.md: LLM provider layer with LangChain + usage ledger.
LangChain stays inside lib/llm/**. Port extraction, extract-criteria and interview questions to
invokeStructured with zod schemas. Add migration 003 and the usage API. Seed model_pricing only with
prices you've verified — leave TODO rows otherwise. Plan first, wait for "go".
```

**Phase 2**
```
Phase 2 of docs/v2/PLAN.md: applicant records + the Jobs module API + delete flows (migration 004,
lib/records, lib/storage, consent/retention, dedupe by email hash and file sha256, jobs CRUD with
requirements versioning and archive-on-delete, DELETE candidate / resume with deletion_log, backfill
from saved_candidates). Read docs/v2/FLOW.md too. Plan first, wait for "go".
```

**Phase 3**
```
Phase 3 of docs/v2/PLAN.md: RAG ingest. Migration 005 with pgvector, the section-aware chunker built
from the structured extraction, embedResume, job_requirements explode + embed, scripts/reindex.ts.
Plan first, wait for "go".
```

**Phase 4**
```
Phase 4 of docs/v2/PLAN.md: the RAG screening pipeline. Hybrid retrieval with RRF, the per-requirement
judge with cited chunk ids (drop hallucinated ids), deterministic rankScore with must-have gating,
pg-boss worker + screening_runs progress, new runs/shortlist APIs. Plan first, wait for "go".
```

**Phase 5**
```
Phase 5 of docs/v2/PLAN.md: UI v2. Match the design reference in docs/v2/design/ (read its README first)
(Jobs, Job shortlist, Candidate evidence, Screen resumes, Talent pool + Settings). Port the tokens, build the
components/ui primitives first, then the pages. Mobile at 390px, a11y ≥ 95. Plan first, wait for "go".
```

**Phase 6**
```
Phase 6 of docs/v2/PLAN.md: talent pool search, match-against-job, add-to-job without re-embedding,
calibration anchors behind a flag, grounded interview questions. Plan first, wait for "go".
```

**Phase 7**
```
Phase 7 of docs/v2/PLAN.md: tracing + scripts/eval.ts with NDCG@10 / Spearman / cost / p95 latency.
Plan first, wait for "go".
```


---

## 7. v2.1 — Module split, requirements versioning, delete flows (after Phase 6)

Source of truth for behaviour: `docs/v2/FLOW.md`. UI: `docs/v2/design/05-jobs.html`, `03-new-screening.html` (now "Screen resumes"), `04-talent-pool.html`.

### 7.1 Migration `009_jobs_and_deletes.sql` (additive)

```sql
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS requirements_version int NOT NULL DEFAULT 1;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
-- status values: open | closed | archived  (add a CHECK if one doesn't exist)

ALTER TABLE job_requirements ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS job_requirements_job_version_idx ON job_requirements (job_description_id, version);

ALTER TABLE applications   ADD COLUMN IF NOT EXISTS requirements_version int;   -- NULL = legacy, treat as 1
ALTER TABLE screening_runs ADD COLUMN IF NOT EXISTS requirements_version int;

CREATE TABLE IF NOT EXISTS deletion_log (
  id bigserial PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('candidate','resume','job')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('deleted','archived')),
  file_sha256 text,            -- resumes only; never names, emails or text
  reason text,
  counts jsonb,                -- { resumes, chunks, applications, scores, questions }
  created_at timestamptz NOT NULL DEFAULT now()
);
```

Backfill: existing `job_requirements` rows are version 1; existing applications get `requirements_version = 1`.

### 7.2 Jobs module (API + UI)

- `GET /api/jobs?status=open|closed|archived` → list with requirement counts and applicant counts.
- `POST /api/jobs` → create job + requirements v1 (one transaction), embed labels.
- `GET /api/jobs/:id` → job + current-version requirements.
- `PATCH /api/jobs/:id` → title, JD, location, status. If requirements changed (labels, kinds, weights, add/remove): bump `requirements_version`, insert the new rows with the new version, embed them, **keep old rows** (old `criterion_scores` still reference them).
- `DELETE /api/jobs/:id` → applications exist: `status='archived'`, `archived_at=now()`. None: hard delete. Both write `deletion_log`; response `{ action: 'archived' | 'deleted' }`.
- `POST /api/jobs/:id/extract-requirements` → LLM extraction, returns rows, doesn't save.
- `POST /api/jobs/:id/rescore` → applications with `requirements_version < job.requirements_version`: judge-only jobs against current requirements (reuse chunks, no extraction or embedding), update `requirements_version`.
- Shortlist API returns `stale: true` per application and a `staleCount`.
- UI `/jobs` per design 05: tabs Open / Closed / Archived, table with Edit / Delete, editor side panel (add + edit), confirm dialog that says **Archive job** or **Delete permanently** depending on applicants. Job page shows a "N scores are stale — Re-score" banner.

### 7.3 Screen resumes = upload & scan only

- Route `/screen` (redirect `/screenings/new` → `/screen`); nav label "Screen resumes".
- `POST /api/runs` takes `jobId` (required). Remove `title` / `jobDescription` from its schema and form: **400 if jobId is missing, unknown, or not `open`**. The run stores the job's `requirements_version`; applications created by it store it too.
- UI per design 03: open-job dropdown + "Manage jobs" link, read-only requirement chips + "Edit in Jobs", then upload / consent / model / run as before. No job fields anywhere on this screen.
- Talent pool "Add to job & screen" also only offers open jobs.

### 7.4 Delete flows (Talent pool + candidate page)

All in `lib/records/deletion.ts`, each in **one transaction**:
- `GET /api/candidates/:id/delete-preview` → `{ name, resumes: [{id, fileName, uploadedAt}], applications, jobs: [title] }`.
- `DELETE /api/candidates/:id` → `UPDATE llm_usage SET application_id = NULL` for their applications → delete `run_files` rows pointing at their applications → `DELETE FROM candidates` (cascades resumes → chunks; applications → criterion_scores, interview_questions). Write `deletion_log` (entity candidate, counts, file hashes only).
- `DELETE /api/resumes/:id` (wrong CV) → null `llm_usage.application_id` for applications using that resume → delete those applications (their scores and questions cascade) → delete the resume (chunks cascade). Candidate stays. Write `deletion_log` (entity resume, file_sha256).
- Afterwards a re-upload of the same file is processed as new (its sha256 row is gone).
- UI: Talent pool result "Delete…" → dialog (design 04) with **Delete resume** and **Delete candidate**; candidate evidence page gets the same "Delete…" in its actions. Toast + remove the row on success.
- No original files are stored, so there's nothing on disk to remove.

### 7.5 Tests and acceptance

- Unit/integration tests (DB-backed where the repo already has that pattern): archive vs hard delete; candidate delete leaves zero rows referencing the candidate and keeps `llm_usage` rows with `application_id` NULL; resume delete keeps the candidate; `deletion_log` rows contain no name/email/text; `POST /api/runs` rejects missing/closed/archived jobs; editing requirements bumps the version and marks applications stale; rescore clears stale without new embedding rows in `llm_usage`.
- The screening screen has no way to create a job; the Jobs screen has no upload.
- `npm run typecheck && npm run lint && npm test` pass.
