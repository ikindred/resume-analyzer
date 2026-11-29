import { describe, expect, it } from "vitest";
import { chunkResume, estimateTokens, MAX_CHUNK_TOKENS } from "@/lib/rag/chunker";
import { freshGrad, oversizedRole, seniorDev, sparse, sparseRawText } from "./fixtures/extractions";

const NOW = new Date("2026-11-29T00:00:00Z");
const allText = (chunks: { content: string }[]) => chunks.map((c) => c.content).join("\n");
const countOf = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe("chunkResume: senior developer", () => {
  const chunks = chunkResume(seniorDev, "ignored raw text", { now: NOW });

  it("makes one chunk per unit, in document order, within 4-15 chunks", () => {
    expect(chunks.map((c) => c.section)).toEqual([
      "summary",
      "experience",
      "experience",
      "experience",
      "project",
      "skills",
      "education",
      "cert",
    ]);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.length).toBeLessThanOrEqual(15);
    expect(chunks.map((c) => c.ordinal)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(chunks.map((c) => c.meta.tag)).toEqual([
      "summary",
      "exp-1",
      "exp-2",
      "exp-3",
      "proj-1",
      "skills",
      "edu",
      "cert",
    ]);
  });

  it("puts title, company, dates, bullets and projectsInclude in the experience chunk", () => {
    const exp = chunks[1];
    expect(exp.content.startsWith("Senior Software Engineer — Acme Logistics (Mar 2023 - Present, Makati, PH)")).toBe(true);
    expect(exp.content).toContain("Tech lead for the web platform squad");
    expect(exp.content).toContain("Dispatch platform:");
    expect(exp.content).toContain("- Mentored 3 junior engineers");
    expect(exp.content).toContain("Projects include:");
    expect(exp.content).toContain("- Realtime driver tracking");
    expect(exp.meta).toMatchObject({
      company: "Acme Logistics",
      title: "Senior Software Engineer",
      start: "2023-03",
      end: "2026-11",
    });
  });

  it("does not repeat bullets when blocks and the flat list both exist", () => {
    expect(countOf(chunks[1].content, "Mentored 3 junior engineers")).toBe(1);
    expect(countOf(chunks[1].content, "Led a team of 5")).toBe(1);
  });

  it("builds one skills chunk from all skills sections, and one cert chunk with trainings", () => {
    const skills = chunks.find((c) => c.section === "skills")!;
    expect(skills.content).toContain("Frontend: React, Next.js, TypeScript, Tailwind CSS");
    expect(skills.content).toContain("Cloud: AWS, Docker, Terraform");

    const cert = chunks.find((c) => c.section === "cert")!;
    expect(cert.content).toContain("AWS Certified Developer - Associate");
    expect(cert.content).toContain("2022: DVA-C02");
    expect(cert.content).toContain("- Secure coding bootcamp");
  });

  it("never puts the candidate name in a chunk", () => {
    expect(allText(chunks)).not.toContain("Jane");
  });

  it("does not add raw chunks when the extraction is rich", () => {
    expect(chunks.some((c) => c.section === "raw")).toBe(false);
  });
});

describe("chunkResume: fresh graduate", () => {
  it("handles a missing summary, flat skills and trainings without certificates", () => {
    const chunks = chunkResume(freshGrad, "", { now: NOW });
    expect(chunks.map((c) => c.section)).toEqual(["experience", "skills", "education", "training"]);
    expect(chunks[1].content).toBe("Skills\nPython, SQL, Excel, Communication");
    expect(chunks[2].content).toContain("BS Statistics, De La Salle University (2025)");
    expect(chunks[3].content).toContain("- Excel Power Query");
  });
});

describe("chunkResume: sparse extraction", () => {
  it("appends raw-text chunks only when the extraction is sparse", () => {
    const chunks = chunkResume(sparse, sparseRawText, { now: NOW });
    expect(chunks[0].section).toBe("skills");
    const raw = chunks.filter((c) => c.section === "raw");
    expect(raw.length).toBeGreaterThanOrEqual(1);
    expect(raw.length).toBeLessThanOrEqual(3);
    expect(raw[0].content).toContain("Hull welder");
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i + 1));
  });

  it("returns nothing for an empty extraction with no raw text", () => {
    expect(chunkResume({}, "")).toEqual([]);
    expect(chunkResume(null, "   ")).toEqual([]);
  });

  it("tolerates junk shapes instead of throwing", () => {
    expect(() =>
      chunkResume({ experience: "nope", skillsSections: [null, 3], education: [{}] }, ""),
    ).not.toThrow();
  });
});

describe("chunkResume: oversized entries", () => {
  const chunks = chunkResume(oversizedRole, "", { now: NOW });
  const experience = chunks.filter((c) => c.section === "experience");

  it("splits by bullet groups, repeats the header and stays under the token limit", () => {
    expect(experience.length).toBeGreaterThan(3);
    experience.forEach((chunk, i) => {
      expect(chunk.content.startsWith("Consultant — BigCo (Jan 2010 - Dec 2019)")).toBe(true);
      expect(estimateTokens(chunk.content)).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
      expect(chunk.meta.part).toBe(`${i + 1}/${experience.length}`);
      expect(chunk.meta.tag).toBe("exp-1");
    });
  });

  it("keeps every bullet exactly once across the parts", () => {
    const text = allText(experience);
    for (let i = 1; i <= 300; i += 1) expect(countOf(text, `- Item ${i}: `)).toBe(1);
  });

  it("hard-splits a single bullet larger than the limit without losing words", () => {
    const words = Array.from({ length: 3000 }, (_, i) => `w${i}`);
    const one = { experience: [{ title: "T", company: "C", duration: "", jobResponsibilities: [words.join(" ")] }] };
    const out = chunkResume(one, "").filter((c) => c.section === "experience");
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) expect(estimateTokens(c.content)).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    const rebuilt = out.flatMap((c) => c.content.replace(/^T — C\n(- )?/, "").split(/\s+/));
    expect(rebuilt.filter((w) => /^w\d+$/.test(w))).toEqual(words);
  });
});
