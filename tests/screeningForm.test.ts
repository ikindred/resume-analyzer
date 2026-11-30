import { describe, expect, it } from "vitest";
import { shortlistCsvFileName } from "@/lib/csvExport";
import { explodeCriteria } from "@/lib/rag/requirements";
import { EMPTY_HR_CRITERIA } from "@/lib/hrCriteria";
import {
  addRow,
  removeRow,
  rowsFromDrafts,
  rowsToPayload,
  setWeight,
} from "@/lib/screening/requirementRows";
import { formatFileSize, mergeFiles, removeFile } from "@/lib/screening/uploadFiles";

const rows = rowsFromDrafts(
  explodeCriteria({ ...EMPTY_HR_CRITERIA, mustHaveSkills: ["React", "Node.js"], minYearsExperience: 5, niceToHaveSkills: ["AWS"] }),
);

describe("requirement rows", () => {
  it("starts from the extracted criteria with their default weights", () => {
    expect(rows.map((r) => [r.kind, r.label, r.weight])).toEqual([
      ["must", "React", 5],
      ["must", "Node.js", 5],
      ["yoe", "At least 5 years of experience", 4],
      ["nice", "AWS", 2],
    ]);
  });

  it("clamps the weight to 1-5 and leaves other rows alone", () => {
    expect(setWeight(rows, "seed-0", 9)[0].weight).toBe(5);
    expect(setWeight(rows, "seed-0", 0)[0].weight).toBe(1);
    expect(setWeight(rows, "seed-0", 2)[1].weight).toBe(5);
  });

  it("adds a trimmed requirement with the default weight", () => {
    const result = addRow(rows, { key: "new-1", kind: "soft", label: "  Team lead " });
    expect(result.ok && result.rows.at(-1)).toMatchObject({ key: "new-1", kind: "soft", label: "Team lead", weight: 3 });
  });

  it("refuses empty, duplicate and protected-trait requirements with a readable reason", () => {
    expect(addRow(rows, { key: "k", kind: "must", label: "  " })).toEqual({ ok: false, error: "Type the requirement first." });
    expect(addRow(rows, { key: "k", kind: "must", label: "react" })).toMatchObject({ ok: false, error: expect.stringContaining("already") });
    expect(addRow(rows, { key: "k", kind: "must", label: "Under 30 years old" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("RA 10911"),
    });
  });

  it("removes by key and builds the API payload (minValue only for experience)", () => {
    const left = removeRow(rows, "seed-1");
    expect(left.map((r) => r.label)).not.toContain("Node.js");
    expect(rowsToPayload(rows)[2]).toEqual({ kind: "yoe", label: "At least 5 years of experience", weight: 4, minValue: 5 });
    expect(rowsToPayload(rows)[0].minValue).toBeNull();
  });
});

const file = (name: string, size = 1000, type = "application/pdf", lastModified = 1): File => {
  const f = new File([new Uint8Array(size)], name, { type, lastModified });
  return f;
};

describe("mergeFiles", () => {
  const limits = { maxFiles: 2, maxBytes: 2000 };

  it("accepts PDFs and .docx and keeps the existing ones", () => {
    const first = file("a.pdf");
    const merged = mergeFiles([first], [file("b.docx", 500, "")], limits);
    expect(merged.files.map((f) => f.name)).toEqual(["a.pdf", "b.docx"]);
    expect(merged.problems).toEqual([]);
  });

  it("explains each refused file", () => {
    const merged = mergeFiles(
      [],
      [file("notes.txt", 10, "text/plain"), file("old.doc", 10, "application/msword"), file("big.pdf", 5000), file("empty.pdf", 0)],
      limits,
    );
    expect(merged.files).toEqual([]);
    expect(merged.problems).toEqual([
      '"notes.txt" is not a PDF or .docx file.',
      '"old.doc" is a legacy .doc file. Save it as .docx or PDF first.',
      '"big.pdf" is larger than 2 KB.',
      '"empty.pdf" is empty.',
    ]);
  });

  it("skips duplicates and stops at the per-run limit", () => {
    const a = file("a.pdf");
    const merged = mergeFiles([a], [file("a.pdf"), file("b.pdf", 900, "application/pdf", 2), file("c.pdf", 900, "application/pdf", 3)], limits);
    expect(merged.files.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(merged.problems).toEqual(['"a.pdf" is already in the list.', "1 file not added: the limit is 2 per run."]);
  });

  it("removes one file and formats sizes", () => {
    const a = file("a.pdf");
    const b = file("b.pdf");
    expect(removeFile([a, b], a)).toEqual([b]);
    expect(formatFileSize(512)).toBe("1 KB");
    expect(formatFileSize(300 * 1024)).toBe("300 KB");
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
  });
});

describe("shortlistCsvFileName", () => {
  it("slugs the title and appends the date", () => {
    expect(shortlistCsvFileName("Senior Full-Stack Developer!", new Date("2026-11-30T10:00:00Z"))).toBe(
      "shortlist-senior-full-stack-developer-2026-11-30.csv",
    );
    expect(shortlistCsvFileName("???", new Date("2026-11-30T10:00:00Z"))).toBe("shortlist-job-2026-11-30.csv");
  });
});
