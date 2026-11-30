# ResumeIQ v2 — Process flow

Three modules, each doing exactly one job. Whiteboard version (owner-only): https://claude.ai/artifact/RcqmDivS3yQ5xShFmVAPbg

Legend: **[you]** = what the user does · **[hood]** = under the hood · **[delete]** = removes data

## 1. Jobs — manage jobs only (no resume uploads)

1. **[you]** Jobs list: add, edit, delete. Tabs Open / Closed / Archived.
2. **[you]** Add / edit a job: title, job description, location, status (open · closed).
3. **[hood]** Extract requirements (LLM + zod) → editable rows: kind, label, weight 1–5. Age and protected traits dropped.
4. **[hood]** Save → `job_descriptions` + `job_requirements` (version N); each requirement label embedded.
5. **[hood]** Edited after a screening → `requirements_version` bumped, old rows kept; applications scored on an older version are flagged stale; **Re-score** runs the judge only (no re-extraction, no re-embedding).
6. **[delete]** Delete job → confirm. Has applicants: **archived** (hidden from Jobs default tab and the screening picker; shortlist kept). No applicants: hard delete, cascades its requirements. Writes `deletion_log`.

→ Saved open jobs fill the job picker in Screen resumes.

## 2. Screen resumes — upload & scan only (no job creation)

1. **[you]** Pick an existing open job from a dropdown ("Manage jobs" links to Jobs).
2. **[you]** Upload PDF / .docx, tick consent, choose provider + model, Run.
3. **[hood]** `POST /api/runs { jobId, … }` → 400 unless the job exists and is open → `screening_runs` (queued, with the job's requirements_version); sha256 per file.
4. **[hood]** Known hash → reuse the resume. New → the upload waits in `run_files.content` (cleared once processed; no files on disk), extract text (unpdf / mammoth), OCR if scanned.
5. **[hood]** Structured extraction (LLM) → upsert candidate by email hash; YOE, gaps, companies computed in code (`resumes.facts`).
6. **[hood]** Chunk by section → embed → `resume_chunks` (pgvector + tsvector).
7. **[hood]** pg-boss worker, per requirement: hybrid retrieve top 5 chunks (RRF) → judge → rating + confidence + cited chunk ids (unknown ids dropped). `yoe` judged in code.
8. **[hood]** `computeRankScore` in code + must-have gate → `applications`, `criterion_scores`.
9. **[you]** Shortlist appears on the job page. Every model and embedding call logged to `llm_usage`.

→ Screened candidates land in the talent pool.

## 3. Talent pool — search & clean up

1. **[you]** Search the pool in plain words, or match against a job.
2. **[hood]** Embed query → hybrid search over all chunks → group by candidate → best chunk as snippet. Expired-retention records excluded.
3. **[you]** Add to job & screen → new application (`source='talent_pool'`), reuses chunks; judge only, no new embeddings.
4. **[delete]** "Delete…" → dialog from `GET /api/candidates/:id/delete-preview` (name, resumes, applications, jobs) with two choices:
   - **4a. Delete candidate** → `DELETE /api/candidates/:id`
   - **4b. Delete this resume only** (wrong CV) → `DELETE /api/resumes/:id`
5. **[hood]** One transaction. 4a: `UPDATE llm_usage SET application_id = NULL` for their applications → delete candidate → cascades resumes, resume_chunks, applications, criterion_scores, interview_questions. 4b: delete that resume, its chunks, and the applications/scores that used it; the candidate stays.
6. **[hood]** In the same transaction: the person's `run_files` rows are deleted (file names can hold names) and the v1 copy in `saved_candidates` of a backfilled resume goes too. No originals are stored on disk. `llm_usage` rows kept (billing history stays, no link to the person).
7. **[hood]** `deletion_log` row: entity, id, file hash, reason, counts. No names, emails or resume text.
