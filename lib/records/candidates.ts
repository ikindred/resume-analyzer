import type { Queryable } from "@/lib/records/db";
import { hashEmail, normalizeEmail, normalizeName, normalizePhone } from "@/lib/records/identity";

export interface CandidateInput {
  fullName: string;
  email: string;
  phone: string;
  location: string;
  /** Set when the recruiter confirmed applicants agreed to data processing. */
  consentAt: Date | null;
  /** ISO date; see `retainUntil`. */
  retainUntil: string | null;
}

export interface CandidateRow {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  consent_at: Date | null;
  retain_until: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Keep the stored value unless the new one is non-empty. */
const FILL_BLANK = (col: string) =>
  `${col} = COALESCE(NULLIF(EXCLUDED.${col}, ''), candidates.${col})`;

/**
 * Dedupe order: (1) `email_hash` (atomic `ON CONFLICT`, safe under concurrent uploads),
 * (2) with no valid email, normalized name AND phone (both required; a name alone never merges),
 * (3) otherwise a new row. Existing values are kept unless the new ones are non-empty;
 * `consent_at` is first-write-wins and `retain_until` only ever moves later.
 */
export async function upsertCandidate(
  db: Queryable,
  input: CandidateInput,
): Promise<{ id: string; created: boolean }> {
  const email = normalizeEmail(input.email);
  const emailHash = hashEmail(input.email);
  const fullName = input.fullName.trim();
  const phone = input.phone.trim();
  const location = input.location.trim();

  if (emailHash) {
    const res = await db.query<{ id: string; created: boolean }>(
      `INSERT INTO candidates (full_name, email, email_hash, phone, location, consent_at, retain_until)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (email_hash) DO UPDATE SET
         ${FILL_BLANK("full_name")},
         ${FILL_BLANK("phone")},
         ${FILL_BLANK("location")},
         consent_at = COALESCE(candidates.consent_at, EXCLUDED.consent_at),
         retain_until = GREATEST(candidates.retain_until, EXCLUDED.retain_until),
         updated_at = now()
       RETURNING id, (xmax = 0) AS created`,
      [fullName, email, emailHash, phone, location, input.consentAt, input.retainUntil],
    );
    return res.rows[0];
  }

  const nameKey = normalizeName(fullName);
  const phoneKey = normalizePhone(phone);
  if (nameKey && phoneKey) {
    const found = await db.query<{ id: string }>(
      `UPDATE candidates SET
         location = COALESCE(NULLIF($3, ''), location),
         consent_at = COALESCE(consent_at, $4),
         retain_until = GREATEST(retain_until, $5),
         updated_at = now()
       WHERE id = (
         SELECT id FROM candidates
         WHERE lower(btrim(full_name)) = $1
           AND regexp_replace(phone, '\\D', '', 'g') = $2
         ORDER BY created_at LIMIT 1)
       RETURNING id`,
      [nameKey, phoneKey, location, input.consentAt, input.retainUntil],
    );
    if (found.rows[0]) return { id: found.rows[0].id, created: false };
  }

  const inserted = await db.query<{ id: string }>(
    `INSERT INTO candidates (full_name, email, email_hash, phone, location, consent_at, retain_until)
     VALUES ($1, NULLIF($2, ''), NULL, $3, $4, $5, $6) RETURNING id`,
    [fullName, email, phone, location, input.consentAt, input.retainUntil],
  );
  return { id: inserted.rows[0].id, created: true };
}

/** Re-upload of a known resume with consent: record consent, extend (never shorten) retention. */
export async function extendCandidateRetention(
  db: Queryable,
  candidateId: string,
  consentAt: Date,
  retainUntil: string,
): Promise<void> {
  await db.query(
    `UPDATE candidates SET
       consent_at = COALESCE(consent_at, $2),
       retain_until = GREATEST(retain_until, $3),
       updated_at = now()
     WHERE id = $1`,
    [candidateId, consentAt, retainUntil],
  );
}

/** Full row including contact details: only for the candidate detail endpoint. */
export async function getCandidate(
  db: Queryable,
  id: string,
): Promise<CandidateRow | null> {
  const res = await db.query<CandidateRow>(
    `SELECT id, full_name, email, phone, location, consent_at,
            retain_until::text AS retain_until, created_at, updated_at
     FROM candidates WHERE id = $1`,
    [id],
  );
  return res.rows[0] ?? null;
}
