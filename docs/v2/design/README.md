# ResumeIQ v2 — Design reference

Process flow for these screens: `../FLOW.md`.

Exported from the Claude Design canvas (owner-only link: https://claude.ai/artifact/Ro6kVj4gRmC5jwNSsAb7Zm).
These `.html` files are **reference markup**, not runnable pages: they use the canvas runtime
(`<x-dc>`, `<sc-for>`, `{{holes}}`, a `DCLogic` class). Read them for layout, spacing, copy, colors and
component structure, then rebuild in Next.js + Tailwind. Sample data in each file's `renderVals()` shows
the data shape each screen needs.

| File | Route (v2) | What it shows |
|---|---|---|
| 01-job-shortlist.html | `/jobs/[id]` | Stat tiles, requirement chips with weights, ranked table, Passed gate / Gated tabs |
| 02-candidate-evidence.html | `/jobs/[id]/candidates/[appId]` | Score ring, recruiter rating, criterion list → cited evidence chunks, computed facts, summary, interview questions |
| 03-screen-resumes.html | `/screen` | Open-job dropdown (no job creation), read-only requirement chips, upload + consent, provider toggle (Anthropic/OpenAI) + model cards, run summary |
| 04-talent-pool.html | `/talent-pool` | Free-text hybrid search, filter chips, match-against-job, results with matched chunk snippet, Delete… dialog (delete resume vs delete candidate) |
| 05-jobs.html | `/jobs` | Jobs table with Edit / Delete, editor panel (title, location, status, JD → extract requirements, weights), archive-vs-delete confirm |

## Tokens
- Ink (sidebar, primary buttons): `#0B1B2E`; nav active `#16304D`; nav card `#122842`
- Ground `#F4F6F9`, cards `#FFFFFF`, border `#E3E8EF`, divider `#EEF1F5`, muted text `#5B6B7F`, body text `#334155`
- Accent teal `#14B8A6` (fills/bars), accent text `#0F766E`, accent soft `#E6F7F4`, accent deep `#0B5A54`
- Gated / warning: `#B45309` on `#FEF3E2`; text `#92400E`
- Status pills: shortlisted `#DCFCE7`/`#166534`, interview `#DBEAFE`/`#1E40AF`, screened `#EEF2F7`/`#334155`
- Fonts: Space Grotesk (headings, numbers), Inter (UI/body)
- Radius: cards 14px, inputs/buttons 10px, chips 999px; min touch target 44px
- Layout: sidebar 220–260px + content; sidebar stacks above content on mobile
