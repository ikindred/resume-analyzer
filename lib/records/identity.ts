import { createHash } from "node:crypto";

export function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Lower-cased, trimmed email, or "" when it does not look like an address. */
export function normalizeEmail(raw: string | null | undefined): string {
  const email = (raw ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

/** sha256(lower(trim(email))) as stored in `candidates.email_hash`; null without a valid email. */
export function hashEmail(raw: string | null | undefined): string | null {
  const email = normalizeEmail(raw);
  return email ? sha256Hex(email) : null;
}

/** Lower-cased name with collapsed whitespace; matches the SQL `lower(btrim(full_name))` index. */
export function normalizeName(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

const MIN_PHONE_DIGITS = 7;

/** Digits only; "" when too short to identify anyone. */
export function normalizePhone(raw: string | null | undefined): string {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length >= MIN_PHONE_DIGITS ? digits : "";
}
