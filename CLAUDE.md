# ResumeIQ — Claude Code project guide

ResumeIQ ranks job applicants against a recruiter's requirements, keeps applicant records, and generates interview questions. v2 is in progress: **read `docs/v2/PLAN.md` before any work** and only work on the phase you're asked for.

## Stack
- Next.js 14 (App Router, `runtime = "nodejs"` routes), React 18, TypeScript, Tailwind 3
- Postgres via `pg` (`lib/db.ts`), migrations in `migrations/` run by `npm run migrate`
- pgvector for embeddings (v2), pg-boss for background screening runs (v2)
- LLMs: OpenAI + Anthropic through **LangChain.js, confined to `lib/llm/**`**
- Parsing: `unpdf` (PDF text), `mammoth` (.docx), vision OCR fallback for scanned PDFs
- PDF reports: `pdf-lib` (`lib/pdfReport.ts`)

## Commands
```bash
npm run dev          # Next dev server
npm run migrate      # apply new migrations
npm run seed         # seed data (model pricing in v2)
npm run worker       # (v2) pg-boss screening worker
npm run typecheck && npm run lint && npm test   # must pass before you finish
```

## Rules
- Plan first, wait for "go", then implement. One phase per session.
- Never edit `.env.local`; document new vars in `.env.example`.
- Never edit an applied migration; add a new numbered file.
- Only `lib/llm/**` may import `@langchain/*`. Every model and embedding call goes through `lib/llm` so it's recorded in `llm_usage`.
- Every LLM output is parsed with a zod schema from `lib/schemas/`.
- Module boundaries (see `docs/v2/FLOW.md`): Jobs manages jobs and requirements only; Screen resumes only uploads and scans against an existing open job and never creates jobs; Talent pool searches and deletes. Deletes run in one transaction, null out `llm_usage.application_id`, remove stored files, and write `deletion_log` with no personal data.
- Ranking math is deterministic TypeScript (`lib/scoring/`). LLMs rate individual criteria with cited evidence; they never produce the final order.
- Years of experience, gaps and company count are computed in code (`lib/scoring/facts.ts`), not by the LLM.
- Compliance: no age-based criteria (RA 10911); no protected traits (sex, civil status, religion, health) in criteria, prompts or interview questions. Applicant data needs consent and a retention date (RA 10173).
- Never invent model IDs or prices. Model allowlist: `lib/llm/providers.ts`.
- Pure logic gets vitest unit tests; mock LLM calls in tests.
- Keep the UI matched to `docs/v2/design/` (tokens in `tailwind.config.ts`).
