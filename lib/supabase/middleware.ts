import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseEnv } from "@/lib/supabase/env";

export interface SessionResult {
  /** Carries any refreshed session cookies: return it (or copy its cookies) to the browser. */
  response: NextResponse;
  /** Verified token claims of the signed-in user, or null. */
  claims: { sub?: string; email?: string } | null;
}

/**
 * Reads the Supabase session from the request cookies and refreshes it when it is about to expire.
 * Uses `getClaims()`, which verifies the token signature (against the project's cached keys) instead
 * of trusting the cookie, without a round trip to Supabase on every request.
 */
export async function updateSession(request: NextRequest, env: SupabaseEnv): Promise<SessionResult> {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(env.url, env.anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  return { response, claims: data?.claims ?? null };
}
