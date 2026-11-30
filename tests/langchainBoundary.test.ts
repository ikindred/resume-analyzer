import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** CLAUDE.md: only lib/llm/** may import @langchain/* (and vendor SDKs), so every call hits the ledger. */
const ROOT = process.cwd();
const SCANNED = ["app", "components", "lib", "scripts"];
const LLM_DIR = path.join("lib", "llm");
const SOURCE = /\.(ts|tsx|js|jsx|mjs)$/;

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : SOURCE.test(entry.name) ? [full] : [];
  });
}

function offenders(pattern: RegExp): string[] {
  return SCANNED.flatMap((dir) => walk(path.join(ROOT, dir)))
    .map((file) => path.relative(ROOT, file))
    .filter((file) => !file.startsWith(LLM_DIR + path.sep))
    .filter((file) => pattern.test(fs.readFileSync(path.join(ROOT, file), "utf8")));
}

describe("LLM boundary", () => {
  it("has no @langchain/* import outside lib/llm", () => {
    expect(offenders(/@langchain\//)).toEqual([]);
  });

  it("has no direct vendor SDK import outside lib/llm", () => {
    expect(offenders(/from\s+["'](openai|@anthropic-ai\/sdk)["']/)).toEqual([]);
  });
});
