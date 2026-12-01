"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DeleteCandidateDialog } from "@/components/candidate/DeleteCandidateDialog";
import { RecommendationBadge } from "@/components/jobs/ScreeningReport";
import type { Recommendation } from "@/lib/scoring/recommendation";
import { Button, Chip, Input, Notice, Select, ToggleChip } from "@/components/ui";
import { formatYears, relativeTime } from "@/lib/format";
import {
  ACTIVE_WITHIN_MONTHS,
  filterPool,
  MIN_YEARS_FILTER,
  type PoolCandidate,
  type PoolFilters,
} from "@/lib/talent/poolFilters";
import {
  addPoolToJob,
  searchTalentPool,
  TalentSearchUnavailableError,
  type TalentSearchFilters,
  type TalentSearchHit,
} from "@/lib/talent/client";
import { errorMessage } from "@/lib/ui/http";

interface TalentPoolBrowserProps {
  candidates: PoolCandidate[];
  counts: { candidates: number; resumesIndexed: number };
  jobs: Array<{ id: string; title: string }>;
  /** "" = free search with no job. */
  initialJobId: string;
}

interface CardData {
  key: string;
  name: string;
  title: string;
  totalYears: number | null;
  lastScreenedAt: string | null;
  skills: string[];
  score: { value: string; label: string } | null;
  mustMet: { met: number; total: number } | null;
  snippet: { tag: string; text: string } | null;
  profileHref: string | null;
  /** Already screened for the matched job: ranked by the real score, nothing left to add. */
  screenedTier: Recommendation | null;
}

const hitToCard = (hit: TalentSearchHit): CardData => ({
  key: hit.candidateId,
  name: hit.fullName || "Unnamed candidate",
  title: hit.title,
  totalYears: hit.totalYears,
  lastScreenedAt: hit.lastScreenedAt,
  skills: hit.skills,
  score: hit.screened
    ? { value: String(Math.round(hit.matchScore)), label: "score" }
    : { value: `${Math.round(hit.matchScore)}%`, label: "match" },
  mustMet: hit.mustMet ?? null,
  snippet: hit.snippet,
  profileHref: hit.applicationId && hit.jobId ? `/jobs/${hit.jobId}/candidates/${hit.applicationId}` : null,
  screenedTier: hit.screened?.recommendation ?? null,
});

const candidateToCard = (c: PoolCandidate): CardData => ({
  key: c.candidateId,
  name: c.fullName || "Unnamed candidate",
  title: c.title,
  totalYears: c.totalYears,
  lastScreenedAt: c.lastScreenedAt,
  skills: c.skills,
  score: c.lastScore === null ? null : { value: String(Math.round(c.lastScore)), label: "last score" },
  mustMet: null,
  snippet: null,
  profileHref: c.applicationId && c.jobId ? `/jobs/${c.jobId}/candidates/${c.applicationId}` : null,
  screenedTier: null,
});

type ToggleFilters = Omit<PoolFilters, "query">;

const parseSkills = (text: string): string[] =>
  text
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 10);

function toServerFilters(filters: ToggleFilters, skillsText: string): TalentSearchFilters {
  const skills = parseSkills(skillsText);
  return {
    ...(skills.length > 0 ? { skills } : {}),
    ...(filters.minYears ? { minYears: MIN_YEARS_FILTER } : {}),
    ...(filters.notRejected ? { excludeRejected: true } : {}),
    ...(filters.activeRecently ? { screenedWithinMonths: ACTIVE_WITHIN_MONTHS } : {}),
  };
}

interface PoolCardProps {
  card: CardData;
  canAdd: boolean;
  adding: boolean;
  onAdd: (card: CardData) => void;
  onDelete: (card: CardData) => void;
}

function PoolCard({ card, canAdd, adding, onAdd, onDelete }: PoolCardProps) {
  return (
    <li className="flex flex-wrap items-start gap-[18px] rounded-card border border-line bg-surface px-5 py-[18px]">
      <div className="w-[58px] shrink-0 text-center">
        {card.score ? (
          <>
            <div className="font-display text-[22px] font-bold text-accent-text">{card.score.value}</div>
            <div className="text-[11px] font-semibold text-muted">{card.score.label}</div>
          </>
        ) : null}
      </div>
      <div className="min-w-0 flex-[1_1_320px]">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {card.profileHref ? (
            <Link href={card.profileHref} className="inline-flex min-h-11 items-center text-base font-bold text-fg hover:text-accent-text hover:underline">
              {card.name}
            </Link>
          ) : (
            <span className="text-base font-bold text-fg">{card.name}</span>
          )}
          <span className="text-[13px] text-muted">
            {[card.title, `${formatYears(card.totalYears)} yrs`, `last screened ${relativeTime(card.lastScreenedAt)}`]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
        {card.mustMet || card.screenedTier ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {card.screenedTier ? <RecommendationBadge tier={card.screenedTier} /> : null}
            {card.mustMet ? (
              <Chip
                tone={card.mustMet.met === card.mustMet.total ? "ok" : "gate"}
                className="px-2.5 py-1 text-xs font-semibold"
              >
                {card.mustMet.met} of {card.mustMet.total} must-haves {card.screenedTier ? "met" : "covered"}
              </Chip>
            ) : null}
          </div>
        ) : null}
        {card.skills.length > 0 ? (
          <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
            {card.skills.map((skill) => (
              <li key={skill}>
                <Chip className="px-[9px] py-[3px] text-xs font-semibold">{skill}</Chip>
              </li>
            ))}
          </ul>
        ) : null}
        {card.snippet ? (
          <p className="mt-2.5 rounded-control border border-divider bg-ground px-3 py-2.5 text-[13px] leading-normal text-body">
            <span className="mr-1.5 rounded-md bg-accent-soft px-[7px] py-0.5 text-[11px] font-bold text-accent-deep">
              {card.snippet.tag}
            </span>
            {card.snippet.text}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col gap-2">
        {card.screenedTier ? null : (
          <Button
            variant="primary"
            disabled={!canAdd || adding}
            onClick={() => onAdd(card)}
            aria-describedby="pool-add-note"
            className="text-[13px]"
          >
            {adding ? "Adding…" : "Add to job & screen"}
          </Button>
        )}
        {card.profileHref ? (
          <Button href={card.profileHref} className="text-[13px]">
            Open profile
          </Button>
        ) : null}
        <Button variant="danger" onClick={() => onDelete(card)} aria-label={`Delete ${card.name}`} className="text-[13px]">
          Delete…
        </Button>
      </div>
    </li>
  );
}

export function TalentPoolBrowser({ candidates, counts, jobs, initialJobId }: TalentPoolBrowserProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [skillsText, setSkillsText] = useState("");
  const [applied, setApplied] = useState("");
  const [filters, setFilters] = useState<ToggleFilters>({
    minYears: false,
    notRejected: false,
    activeRecently: false,
  });
  const [jobId, setJobId] = useState(initialJobId);
  const [hits, setHits] = useState<TalentSearchHit[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());

  const jobTitle = jobs.find((j) => j.id === jobId)?.title ?? "";

  // Arriving with a job picked (from the job page) ranks its applicants right away.
  useEffect(() => {
    if (initialJobId) void search();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  async function search(next: { jobId?: string; filters?: ToggleFilters } = {}) {
    const searchJobId = next.jobId ?? jobId;
    const searchFilters = next.filters ?? filters;
    setApplied(query);
    // Nothing to search for: show the directory again.
    if (!query.trim() && !searchJobId) {
      setHits(null);
      setNotice(null);
      return;
    }
    setBusy(true);
    try {
      setHits(
        await searchTalentPool({
          query: query.trim(),
          jobId: searchJobId || undefined,
          filters: toServerFilters(searchFilters, skillsText),
        }),
      );
      setNotice(null);
    } catch (err) {
      setHits(null);
      setNotice(
        err instanceof TalentSearchUnavailableError
          ? "Search is not available right now. Showing the directory, filtered by name, title and skills."
          : errorMessage(err, "Search failed."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function add(card: CardData) {
    if (!jobId) return;
    setAddingKey(card.key);
    setNotice(null);
    try {
      const result = await addPoolToJob({ jobId, candidateIds: [card.key] });
      router.push(`/jobs/${result.jobId}/screening/${result.runId}`);
    } catch (err) {
      setNotice(errorMessage(err, "Could not add the candidate to the job."));
      setAddingKey(null);
    }
  }

  const allCards =
    hits !== null
      ? hits.map(hitToCard)
      : filterPool(candidates, { query: applied, ...filters }).map(candidateToCard);
  const cards = allCards.filter((card) => !removed.has(card.key));

  const toggle = (key: keyof ToggleFilters) => (value: boolean) => {
    const next = { ...filters, [key]: value };
    setFilters(next);
    if (hits !== null) void search({ filters: next });
  };

  return (
    <>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
        className="flex flex-wrap gap-2.5"
      >
        <label htmlFor="pool-query" className="sr-only">
          Search the talent pool
        </label>
        <Input
          id="pool-query"
          type="search"
          value={query}
          placeholder="React developers who have shipped payments features"
          onChange={(e) => setQuery(e.target.value)}
          className="h-[52px] min-w-0 flex-[1_1_320px] rounded-xl border-line-strong px-4 text-[15px]"
        />
        <Button type="submit" variant="primary" disabled={busy} className="min-h-[52px] rounded-xl px-[22px] text-[15px]">
          {busy ? "Searching…" : "Search"}
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-muted">Filters</span>
        <ToggleChip pressed={filters.minYears} onPressedChange={toggle("minYears")}>{MIN_YEARS_FILTER}+ yrs</ToggleChip>
        <ToggleChip pressed={filters.notRejected} onPressedChange={toggle("notRejected")}>Not rejected</ToggleChip>
        <ToggleChip pressed={filters.activeRecently} onPressedChange={toggle("activeRecently")}>Active in last 6 mo</ToggleChip>
        <span className="flex items-center gap-1.5 text-[13px] text-muted">
          <label htmlFor="pool-skills">Skills</label>
          <Input
            id="pool-skills"
            value={skillsText}
            placeholder="react, payments"
            onChange={(e) => setSkillsText(e.target.value)}
            className="h-11 w-44 text-[13px]"
          />
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-muted md:ml-auto">
          <label htmlFor="pool-job">Match against job</label>
          <Select
            id="pool-job"
            value={jobId}
            onChange={(e) => {
              setJobId(e.target.value);
              void search({ jobId: e.target.value });
            }}
            className="h-11 w-auto text-[13px]"
          >
            <option value="">No job — free search</option>
            {jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.title}
              </option>
            ))}
          </Select>
        </span>
      </div>

      {notice ? (
        <Notice tone="info" role="status">
          {notice}
        </Notice>
      ) : null}
      {deleting ? (
        <DeleteCandidateDialog
          candidateId={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={(event) => {
            if (event.kind === "candidate") setRemoved(new Set(removed).add(deleting));
            setNotice(event.kind === "candidate" ? "Candidate deleted." : "Resume deleted. The candidate record stays.");
            setDeleting(null);
            router.refresh();
          }}
        />
      ) : null}
      <p id="pool-add-note" className="m-0 text-xs text-muted">
        {jobId
          ? `Ranks everyone screened for "${jobTitle}" by their score, then pool candidates who could still be added. Adding screens them against its requirements; their resume is not re-processed.`
          : "Pick a job under “Match against job” to rank its applicants or add candidates to it."}
      </p>

      <section aria-label="Results" aria-live="polite">
        {cards.length === 0 ? (
          <p className="rounded-card border border-line bg-surface px-5 py-8 text-sm text-muted">
            {counts.candidates === 0
              ? "No applicants yet. Screen some resumes and they will appear here."
              : hits !== null && jobId
                ? "No one screened for this job matches these filters, and no other pool candidate covers its must-haves."
                : "No one matches these filters."}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {cards.map((card) => (
              <PoolCard
                key={card.key}
                card={card}
                canAdd={Boolean(jobId)}
                adding={addingKey === card.key}
                onAdd={add}
                onDelete={(c) => setDeleting(c.key)}
              />
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted">
        Search by meaning combines vector similarity with keyword match, merged with reciprocal rank fusion. Matching a job looks for
        resume text that covers every must-have. Records past their retention date are hidden.
      </p>
    </>
  );
}
