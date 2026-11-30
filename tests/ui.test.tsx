import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Button,
  Chip,
  EvidenceQuote,
  Field,
  Input,
  ModelCard,
  Notice,
  ProviderToggle,
  RatingDots,
  ScoreBar,
  ScoreRing,
  StatTile,
  StatusPill,
  ToggleChip,
  WeightStepper,
} from "@/components/ui";

const html = (node: React.ReactElement): string => renderToStaticMarkup(node);

describe("components/ui", () => {
  it("Button renders a real button that never submits by default, at 44px", () => {
    const out = html(<Button>Save</Button>);
    expect(out).toContain("<button");
    expect(out).toContain('type="button"');
    expect(out).toContain("min-h-11");
  });

  it("Button with href renders a link", () => {
    const out = html(<Button href="/jobs">Jobs</Button>);
    expect(out).toContain("<a");
    expect(out).toContain('href="/jobs"');
  });

  it("StatusPill and Chip put the meaning in text, not color alone", () => {
    expect(html(<StatusPill status="shortlisted" />)).toContain("Shortlisted");
    expect(html(<Chip tone="gate">Soft · Team lead</Chip>)).toContain("Soft · Team lead");
  });

  it("RatingDots exposes the rating to assistive tech", () => {
    expect(html(<RatingDots rating={2} />)).toContain('aria-label="Rated 2 of 5"');
  });

  it("ScoreRing and ScoreBar show the number", () => {
    expect(html(<ScoreRing score={88} />)).toContain('aria-label="Score 88 out of 100"');
    const bar = html(<ScoreBar score={72} />);
    expect(bar).toContain(">72<");
    expect(bar).toContain('aria-hidden="true"');
  });

  it("StatTile renders label, value and hint", () => {
    const out = html(<StatTile label="Screened" value={24} hint="18 uploads" />);
    expect(out).toContain("Screened");
    expect(out).toContain("24");
    expect(out).toContain("18 uploads");
  });

  it("ProviderToggle uses real radios in a labelled fieldset", () => {
    const out = html(
      <ProviderToggle
        name="provider"
        legend="Provider"
        options={[
          { id: "anthropic", label: "Anthropic" },
          { id: "openai", label: "OpenAI" },
        ]}
        value="anthropic"
        onChange={() => undefined}
      />,
    );
    expect(out).toContain("<fieldset");
    expect(out).toContain("<legend");
    expect(out.match(/type="radio"/g)?.length).toBe(2);
    expect(out.match(/checked=""/g)?.length).toBe(1);
  });

  it("ModelCard is a labelled radio carrying the model name", () => {
    const out = html(
      <ModelCard
        name="model"
        value="claude-sonnet-5-5"
        label="Claude Sonnet 5.5"
        note="Best balance"
        tag="Recommended"
        selected
        onSelect={() => undefined}
      />,
    );
    expect(out).toContain('type="radio"');
    expect(out).toContain("Claude Sonnet 5.5");
    expect(out).toContain("Recommended");
  });

  it("WeightStepper names both buttons after the requirement and disables at the bounds", () => {
    const low = html(<WeightStepper label="React" value={1} onChange={() => undefined} />);
    expect(low).toContain('aria-label="Lower weight for React"');
    expect(low).toContain('aria-label="Raise weight for React"');
    expect(low.match(/disabled=""/g)?.length).toBe(1);
    const high = html(<WeightStepper label="React" value={5} onChange={() => undefined} />);
    expect(high.match(/disabled=""/g)?.length).toBe(1);
  });

  it("Field ties the label to its input", () => {
    const out = html(
      <Field label="Job title" htmlFor="job-title">
        <Input id="job-title" defaultValue="Engineer" />
      </Field>,
    );
    expect(out).toContain('for="job-title"');
    expect(out).toContain('id="job-title"');
  });

  it("ToggleChip is a button with aria-pressed", () => {
    const out = html(
      <ToggleChip pressed onPressedChange={() => undefined}>
        React
      </ToggleChip>,
    );
    expect(out).toContain('aria-pressed="true"');
    expect(out).toContain("<button");
  });

  it("EvidenceQuote shows the citation tag and the quote", () => {
    const out = html(<EvidenceQuote tag="#exp-1 · Lead Engineer">Led the React front end.</EvidenceQuote>);
    expect(out).toContain("<blockquote");
    expect(out).toContain("#exp-1 · Lead Engineer");
    expect(out).toContain("Led the React front end.");
  });

  it("Notice carries the live-region role it is given", () => {
    expect(html(<Notice role="alert">Failed</Notice>)).toContain('role="alert"');
  });
});
