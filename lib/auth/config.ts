/** Pure auth helpers (no I/O), shared by the middleware, the login page and the tests. */

export const LOGIN_PATH = "/login";
export const DEFAULT_AFTER_LOGIN = "/jobs";

/** Reachable without a session: the login page and the sign-out endpoint. */
export function isPublicPath(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname.startsWith("/auth/");
}

/** `AUTH_ALLOWED_EMAILS="a@x.com, b@y.com"` -> lower-cased list. */
export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * With an allowlist only those emails get in. Without one every signed-in user does, which is only
 * safe while public sign-ups are switched off in Supabase (Authentication > Sign In / Providers).
 */
export function isEmailAllowed(email: unknown, allowed: ReadonlyArray<string>): boolean {
  if (allowed.length === 0) return true;
  return typeof email === "string" && allowed.includes(email.trim().toLowerCase());
}

/** Only same-site paths survive ("/jobs?x=1"); anything else (open redirect, loops) goes to the default. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/")) return DEFAULT_AFTER_LOGIN;
  if (next.startsWith("//") || next.startsWith("/\\")) return DEFAULT_AFTER_LOGIN;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(next)) return DEFAULT_AFTER_LOGIN;
  if (next === LOGIN_PATH || next.startsWith(`${LOGIN_PATH}?`) || next.startsWith(`${LOGIN_PATH}/`)) {
    return DEFAULT_AFTER_LOGIN;
  }
  return next;
}
