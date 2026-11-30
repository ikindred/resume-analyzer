import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import { JobEditor } from "@/components/jobs/JobEditor";
import { JobsManager, type JobRowData } from "@/components/jobs/JobsManager";
import { RescoreBanner } from "@/components/jobs/RescoreBanner";
import { ScreenResumesForm } from "@/components/screening/ScreenResumesForm";

const html = (node: React.ReactElement): string => renderToStaticMarkup(node);

const row = (over: Partial<JobRowData> = {}): JobRowData => ({
  id: "11111111-1111-4111-8111-111111111111",
  title: "Senior Full-Stack Developer",
  status: "open",
  location: "Makati",
  updatedAt: "2026-11-01T00:00:00.000Z",
  requirementsVersion: 3,
  requirementCount: 5,
  kindCounts: { must: 4, nice: 1 },
  applicants: 24,
  stale: 0,
  ...over,
});

describe("Screen resumes form", () => {
  const props = {
    jobs: [
      {
        id: "j1",
        title: "Senior Full-Stack Developer",
        location: null,
        requirementsVersion: 3,
        requirements: [
          { id: "r1", ordinal: 1, kind: "must" as const, label: "React", weight: 5, minValue: null },
          { id: "r2", ordinal: 2, kind: "nice" as const, label: "AWS", weight: 2, minValue: null },
        ],
      },
      { id: "j2", title: "Empty job", location: null, requirementsVersion: 1, requirements: [] },
    ],
    initialJobId: null,
    defaultProvider: "anthropic" as const,
    judgeModels: { anthropic: "claude-sonnet-5-5", openai: "gpt-4o-mini" },
    extractModels: { anthropic: "claude-haiku-5-5", openai: "gpt-4o-mini" },
    embeddingLabel: "text-embedding-3-small (OpenAI)",
    limits: { maxFiles: 25, maxBytes: 5 * 1024 * 1024, concurrency: 4 },
  };

  it("offers an existing job and its read-only requirements, with links to Jobs", () => {
    const out = html(<ScreenResumesForm {...props} />);
    expect(out).toContain("Screen against");
    expect(out).toContain("Senior Full-Stack Developer");
    expect(out).toContain('href="/jobs"');
    expect(out).toContain("Manage jobs");
    expect(out).toContain("Edit in Jobs");
    expect(out).toContain("snapshot of requirements v3");
    expect(out).toContain("React");
  });

  it("has no way to create or edit a job", () => {
    const out = html(<ScreenResumesForm {...props} />);
    expect(out).not.toContain("Job title");
    expect(out).not.toContain("Job description");
    expect(out).not.toContain("Extract requirements");
    expect(out).not.toContain("Add requirement");
    expect(out).not.toContain("Save job");
  });

  it("disables a job that has no requirements yet", () => {
    const out = html(<ScreenResumesForm {...props} />);
    expect(out).toMatch(/<option value="j2" disabled="">Empty job \(no requirements yet\)/);
  });
});

describe("Jobs screen", () => {
  it("shows tabs with counts, the table and Edit / Delete, and has no upload", () => {
    const out = html(
      <JobsManager
        jobs={[row(), row({ id: "j2", status: "closed" }), row({ id: "j3", status: "archived", stale: 2 })]}
        initialEditId={null}
      />,
    );
    expect(out).toContain("+ Add job");
    expect(out).toContain("Open (1)");
    expect(out).toContain("Closed (1)");
    expect(out).toContain("Archived (1)");
    expect(out).toContain("4 must · 1 nice");
    expect(out).toContain('aria-label="Delete Senior Full-Stack Developer"');
    expect(out).not.toContain('type="file"');
    expect(out).not.toContain("Browse files");
  });

  it("the editor takes title, location, status, JD and weighted requirements, and no files", () => {
    const out = html(<JobEditor target={{ mode: "new" }} applicants={0} onSaved={() => {}} onCancel={() => {}} />);
    expect(out).toContain("New job");
    expect(out).toContain("Requirements v1");
    expect(out).toContain("Job title");
    expect(out).toContain("Location");
    expect(out).toContain("Extract requirements");
    expect(out).toContain("RA 10911");
    expect(out).not.toContain('type="file"');
  });

  it("names the stale scores and offers Re-score", () => {
    const out = html(<RescoreBanner jobId="j1" staleCount={2} requirementsVersion={4} />);
    expect(out).toContain("2 scores are stale.");
    expect(out).toContain("now v4");
    expect(out).toContain("Re-score");
    expect(html(<RescoreBanner jobId="j1" staleCount={1} requirementsVersion={2} />)).toContain("1 score is stale.");
  });
});
