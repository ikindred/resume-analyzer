/**
 * Stored interview questions (`interview_questions`, migration 008). A set belongs to one application;
 * Regenerate replaces the whole set. Each question links to the requirement it probes.
 */
import type { Queryable } from "@/lib/records/db";

export interface NewInterviewQuestion {
  requirementId: string;
  topic: string;
  question: string;
  why: string;
}

export interface StoredInterviewQuestion {
  id: string;
  requirementId: string | null;
  /** Label of the linked requirement; null once the requirement was deleted. */
  requirementLabel: string | null;
  topic: string;
  question: string;
  why: string;
}

const COLUMNS_PER_ROW = 5;

/** Replaces every question of one application. Call inside a transaction so a failure keeps the old set. */
export async function replaceInterviewQuestions(
  db: Queryable,
  applicationId: string,
  questions: ReadonlyArray<NewInterviewQuestion>,
): Promise<void> {
  await db.query("DELETE FROM interview_questions WHERE application_id = $1", [applicationId]);
  if (questions.length === 0) return;

  const placeholders = questions.map((_, i) => {
    const base = 1 + i * COLUMNS_PER_ROW;
    return `($1, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`;
  });
  const values = questions.flatMap((q, i) => [q.requirementId, i, q.topic, q.question, q.why]);
  await db.query(
    `INSERT INTO interview_questions (application_id, requirement_id, ordinal, topic, question, why)
     VALUES ${placeholders.join(", ")}`,
    [applicationId, ...values],
  );
}

export async function listInterviewQuestions(
  db: Queryable,
  applicationId: string,
): Promise<StoredInterviewQuestion[]> {
  const res = await db.query<{
    id: string;
    requirement_id: string | null;
    label: string | null;
    topic: string;
    question: string;
    why: string;
  }>(
    `SELECT q.id, q.requirement_id, r.label, q.topic, q.question, q.why
       FROM interview_questions q
       LEFT JOIN job_requirements r ON r.id = q.requirement_id
      WHERE q.application_id = $1
      ORDER BY q.ordinal, q.created_at, q.id`,
    [applicationId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    requirementId: r.requirement_id,
    requirementLabel: r.label,
    topic: r.topic,
    question: r.question,
    why: r.why,
  }));
}
