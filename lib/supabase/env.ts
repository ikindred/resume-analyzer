export interface SupabaseEnv {
  url: string;
  /** The publishable (or legacy anon) key. Public by design: it only identifies the project. */
  anonKey: string;
}

/**
 * The two NEXT_PUBLIC values, or null when either is missing. They are read as literal
 * `process.env.NEXT_PUBLIC_*` expressions on purpose: Next.js inlines those at build time, and a
 * dynamic `process.env[name]` would be undefined in the browser and in the Edge middleware.
 */
export function readSupabaseEnv(): SupabaseEnv | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  return url && anonKey ? { url, anonKey } : null;
}
