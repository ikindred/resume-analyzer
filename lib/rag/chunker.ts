/**
 * Section-aware resume chunker. Builds chunks from the STRUCTURED extraction (`resumes.extracted`,
 * stored without contact info), never by splitting raw text, so each chunk is one citable unit:
 * a job, a project, the skills section, education, certifications, or the summary.
 * Pure: no I/O, no clock unless `now` is injected (only "Present" end dates depend on it).
 */
import { parseDuration } from "@/lib/scoring/facts";

export type ChunkSection =
  | "summary"
  | "experience"
  | "project"
  | "skills"
  | "education"
  | "cert"
  | "training"
  | "raw";

export interface ChunkMeta {
  /** Display tag, e.g. "exp-1", "proj-2", "skills". */
  tag: string;
  company?: string;
  title?: string;
  /** "YYYY-MM"; the end of a current role is clamped to the month of `now`. */
  start?: string;
  end?: string;
  /** "i/n" when an over-long entry was split. */
  part?: string;
}

export interface Chunk {
  section: ChunkSection;
  /** Global 1-based document order. */
  ordinal: number;
  content: string;
  meta: ChunkMeta;
}

export const MAX_CHUNK_TOKENS = 1200;
const CHARS_PER_TOKEN = 4;
const MAX_RAW_CHUNKS = 3;
/** Fewer structured chunks than this, or less structured text, means the extraction is sparse. */
const SPARSE_MIN_CHUNKS = 3;
const SPARSE_MIN_CHARS = 300;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

type Json = Record<string, unknown>;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strs(v: unknown): string[] {
  return Array.isArray(v) ? v.map(str).filter(Boolean) : [];
}

function objs(v: unknown): Json[] {
  return Array.isArray(v)
    ? v.filter((x): x is Json => typeof x === "object" && x !== null && !Array.isArray(x))
    : [];
}

function bullets(items: string[]): string[] {
  return items.map((i) => `- ${i}`);
}

function monthLabel(index: number): string {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** An entry before size-splitting: a header line plus atomic groups of lines. */
interface Piece {
  section: ChunkSection;
  header: string;
  groups: string[][];
  meta: ChunkMeta;
}

function joinParts(parts: string[], separator: string): string {
  return parts.filter(Boolean).join(separator);
}

function experiencePiece(entry: Json, n: number, now: Date): Piece | null {
  const title = str(entry.title);
  const company = str(entry.company);
  const duration = str(entry.duration);
  const location = str(entry.location);

  const blocks = objs(entry.jobResponsibilityBlocks)
    .map((b) => ({ subtitle: str(b.subtitle), items: strs(b.items) }))
    .filter((b) => b.items.length > 0);
  const groups: string[][] = [];
  const lead = str(entry.specialistLead);
  if (lead) groups.push([lead]);
  if (blocks.length > 0) {
    for (const b of blocks) groups.push([...(b.subtitle ? [`${b.subtitle}:`] : []), ...bullets(b.items)]);
  } else {
    const items = strs(entry.jobResponsibilities);
    if (items.length > 0) groups.push(bullets(items));
  }
  const projects = strs(entry.projectsInclude);
  if (projects.length > 0) groups.push(["Projects include:", ...bullets(projects)]);

  const where = joinParts([duration, location], ", ");
  const header = joinParts([joinParts([title, company], " — "), where ? `(${where})` : ""], " ");
  if (!header && groups.length === 0) return null;

  const meta: ChunkMeta = { tag: `exp-${n}` };
  if (company) meta.company = company;
  if (title) meta.title = title;
  const range = duration ? parseDuration(duration, now) : null;
  if (range) {
    meta.start = monthLabel(range.start);
    meta.end = monthLabel(range.end);
  }
  return { section: "experience", header, groups, meta };
}

function projectPiece(project: Json, n: number): Piece | null {
  const title = str(project.title);
  const context = str(project.companyOrContext);
  const duration = str(project.duration);
  const items = strs(project.bullets);
  const header = joinParts(
    [joinParts([title, context], " — "), duration ? `(${duration})` : ""],
    " ",
  );
  if (!header && items.length === 0) return null;
  const meta: ChunkMeta = { tag: `proj-${n}` };
  if (title) meta.title = title;
  if (context) meta.company = context;
  return { section: "project", header, groups: items.length > 0 ? [bullets(items)] : [], meta };
}

function skillsPiece(body: Json): Piece | null {
  const sections = objs(body.skillsSections)
    .map((s) => ({ title: str(s.title), items: strs(s.items) }))
    .filter((s) => s.items.length > 0);
  const groups = sections.map((s) => [joinParts([s.title, s.items.join(", ")], ": ")]);
  if (groups.length === 0) {
    const flat = strs(body.skills);
    if (flat.length > 0) groups.push([flat.join(", ")]);
  }
  if (groups.length === 0) return null;
  return { section: "skills", header: "Skills", groups, meta: { tag: "skills" } };
}

function educationPiece(body: Json): Piece | null {
  const lines = objs(body.education)
    .map((e) => {
      const year = str(e.year);
      return joinParts([joinParts([str(e.degree), str(e.school)], ", "), year ? `(${year})` : ""], " ");
    })
    .filter(Boolean);
  if (lines.length === 0) return null;
  return { section: "education", header: "Education", groups: [lines], meta: { tag: "edu" } };
}

function certPiece(body: Json): Piece | null {
  const groups: string[][] = [];
  const certs = objs(body.certificates);
  for (const c of certs) {
    const name = str(c.name);
    if (!name) continue;
    const dated = objs(c.datedItems).map((d) =>
      joinParts([str(d.period), strs(d.items).join("; ")], ": "),
    );
    groups.push([name, ...dated.filter(Boolean).map((d) => `  ${d}`)]);
  }
  const trainings = strs(body.trainings);
  if (trainings.length > 0) groups.push(["Trainings:", ...bullets(trainings)]);
  if (groups.length === 0) return null;
  const hasCerts = certs.some((c) => str(c.name));
  return {
    section: hasCerts ? "cert" : "training",
    header: "Certifications and trainings",
    groups,
    meta: { tag: hasCerts ? "cert" : "training" },
  };
}

function summaryPiece(body: Json): Piece | null {
  const summary = str(body.summary);
  if (!summary) return null;
  return {
    section: "summary",
    header: "Summary",
    groups: [summary.split(/\n+/).map((l) => l.trim()).filter(Boolean)],
    meta: { tag: "summary" },
  };
}

/** Splits an over-long line on whitespace so every piece fits `maxChars`. */
function hardSplit(line: string, maxChars: number): string[][] {
  const out: string[][] = [];
  let current = "";
  const flush = () => {
    if (current) out.push([current]);
    current = "";
  };
  for (const word of line.split(/\s+/).filter(Boolean)) {
    if (word.length > maxChars) {
      flush();
      for (let i = 0; i < word.length; i += maxChars) out.push([word.slice(i, i + maxChars)]);
      continue;
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars) {
      flush();
      current = word;
    } else {
      current = next;
    }
  }
  flush();
  return out;
}

function render(header: string, lines: string[]): string {
  return joinParts([header, ...lines], "\n");
}

/** Piece → one or more contents; a split keeps the header line on every part. */
function splitPiece(piece: Piece): string[] {
  const whole = render(piece.header, piece.groups.flat());
  if (estimateTokens(whole) <= MAX_CHUNK_TOKENS) return [whole];

  const maxChars = MAX_CHUNK_TOKENS * CHARS_PER_TOKEN;
  const budgetChars = Math.max(200, maxChars - piece.header.length - 1);

  // Atomic units: a whole bullet group when it fits, else its lines, else hard-split pieces.
  const units: string[][] = [];
  for (const group of piece.groups) {
    if (render("", group).length <= budgetChars) {
      units.push(group);
      continue;
    }
    for (const line of group) {
      if (line.length <= budgetChars) units.push([line]);
      else units.push(...hardSplit(line, budgetChars));
    }
  }

  const parts: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const unit of units) {
    const unitSize = render("", unit).length + 1;
    if (current.length > 0 && size + unitSize > budgetChars) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(...unit);
    size += unitSize;
  }
  if (current.length > 0) parts.push(current);
  return parts.map((lines) => render(piece.header, lines));
}

function toChunks(pieces: Piece[]): Array<Omit<Chunk, "ordinal">> {
  return pieces.flatMap((piece) => {
    const contents = splitPiece(piece);
    return contents.map((content, i) => ({
      section: piece.section,
      content,
      meta: contents.length > 1 ? { ...piece.meta, part: `${i + 1}/${contents.length}` } : piece.meta,
    }));
  });
}

function rawPieces(rawText: string): Piece[] {
  const paragraphs = rawText
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean))
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) return [];
  return [{ section: "raw", header: "Resume text", groups: paragraphs, meta: { tag: "raw" } }];
}

/**
 * `extracted` is `resumes.extracted` (no contact info). `rawText` is only used when the
 * extraction is sparse (< 3 chunks or < 300 chars), as up to 3 `raw` chunks.
 */
export function chunkResume(
  extracted: unknown,
  rawText = "",
  options: { now?: Date } = {},
): Chunk[] {
  const now = options.now ?? new Date();
  const body: Json = typeof extracted === "object" && extracted !== null ? (extracted as Json) : {};

  const pieces: Piece[] = [];
  const add = (p: Piece | null) => {
    if (p) pieces.push(p);
  };

  add(summaryPiece(body));
  let n = 0;
  for (const entry of objs(body.experience)) {
    const piece = experiencePiece(entry, n + 1, now);
    if (piece) {
      n += 1;
      pieces.push(piece);
    }
  }
  n = 0;
  for (const project of objs(body.standaloneProjects)) {
    const piece = projectPiece(project, n + 1);
    if (piece) {
      n += 1;
      pieces.push(piece);
    }
  }
  add(skillsPiece(body));
  add(educationPiece(body));
  add(certPiece(body));

  const structured = toChunks(pieces);
  const structuredChars = structured.reduce((sum, c) => sum + c.content.length, 0);
  const isSparse = structured.length < SPARSE_MIN_CHUNKS || structuredChars < SPARSE_MIN_CHARS;
  const raw = isSparse ? toChunks(rawPieces(rawText)).slice(0, MAX_RAW_CHUNKS) : [];

  return [...structured, ...raw].map((c, i) => ({ ...c, ordinal: i + 1 }));
}
