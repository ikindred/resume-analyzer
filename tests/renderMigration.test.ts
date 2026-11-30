import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderMigration } from "../scripts/renderMigration.mjs";

const MIGRATION = fs.readFileSync(path.join(process.cwd(), "migrations", "005_rag.sql"), "utf8");

describe("renderMigration", () => {
  it("fills the token with EMBEDDING_DIM", () => {
    expect(renderMigration("embedding vector(__EMBEDDING_DIM__)", { EMBEDDING_DIM: "1024" })).toBe(
      "embedding vector(1024)",
    );
  });

  it("defaults to 1536 when EMBEDDING_DIM is unset or blank", () => {
    expect(renderMigration("vector(__EMBEDDING_DIM__)", {})).toBe("vector(1536)");
    expect(renderMigration("vector(__EMBEDDING_DIM__)", { EMBEDDING_DIM: "  " })).toBe("vector(1536)");
  });

  it("replaces every occurrence", () => {
    expect(renderMigration("__EMBEDDING_DIM__ __EMBEDDING_DIM__", { EMBEDDING_DIM: "8" })).toBe("8 8");
  });

  it("passes a migration without the token through, even with a bad EMBEDDING_DIM", () => {
    expect(renderMigration("SELECT 1;", { EMBEDDING_DIM: "abc" })).toBe("SELECT 1;");
  });

  it.each(["abc", "0", "-5", "1.5", "2001", "3000"])("rejects EMBEDDING_DIM=%s", (bad) => {
    expect(() => renderMigration("vector(__EMBEDDING_DIM__)", { EMBEDDING_DIM: bad })).toThrow(
      "EMBEDDING_DIM must be an integer between 1 and 2000",
    );
  });
});

describe("migrations/005_rag.sql", () => {
  it("takes the vector size from EMBEDDING_DIM, never a literal", () => {
    expect(MIGRATION).not.toMatch(/vector\(\d+\)/);
    expect(MIGRATION.match(/vector\(__EMBEDDING_DIM__\)/g)).toHaveLength(2);
    expect(renderMigration(MIGRATION, { EMBEDDING_DIM: "1024" })).toContain("embedding vector(1024) NOT NULL");
  });

  it("installs pgvector and fails loudly on a dimension mismatch", () => {
    expect(MIGRATION).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(MIGRATION).toContain("RAISE EXCEPTION 'EMBEDDING_DIM mismatch");
    expect(renderMigration(MIGRATION, { EMBEDDING_DIM: "1024" })).toContain("expected int := 1024");
  });

  it("indexes embeddings (hnsw cosine) and keywords (gin)", () => {
    expect(MIGRATION).toContain("USING hnsw (embedding vector_cosine_ops)");
    expect(MIGRATION).toContain("USING gin (tsv)");
  });

  it("adds the embedding price without editing earlier pricing rows", () => {
    expect(MIGRATION).toContain("'text-embedding-3-small', '2026-11-29', 0.0200, 0.0000");
  });
});
