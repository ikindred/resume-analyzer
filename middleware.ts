/**
 * Login gate. Every page and API route needs a verified Supabase session, except the login page and
 * the sign-out endpoint. The app holds applicant data (RA 10173), so it fails CLOSED:
 * - not signed in: pages redirect to /login, API routes answer 401;
 * - signed in but not on `AUTH_ALLOWED_EMAILS` (when set): pages go back to /login with an error, API 403;
 * - Supabase env missing in production: 503 for everything.
 * Outside production a missing Supabase env lets requests through, so local dev works without it.
 */
import { NextResponse, type NextRequest } from "next/server";
import { isEmailAllowed, isPublicPath, LOGIN_PATH, parseAllowedEmails } from "@/lib/auth/config";
import { readSupabaseEnv } from "@/lib/supabase/env";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const env = readSupabaseEnv();

  if (!env) {
    if (process.env.NODE_ENV === "production") {
      return new NextResponse("Sign-in is not configured on the server.", { status: 503 });
    }
    return NextResponse.next();
  }

  const { response, claims } = await updateSession(request, env);
  if (isPublicPath(pathname)) return response;

  const signedIn = claims !== null;
  const allowed = signedIn && isEmailAllowed(claims.email, parseAllowedEmails(process.env.AUTH_ALLOWED_EMAILS));
  if (allowed) return response;

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: signedIn ? "This account is not allowed." : "Sign in to continue." },
      { status: signedIn ? 403 : 401 },
    );
  }

  const login = request.nextUrl.clone();
  login.pathname = LOGIN_PATH;
  login.search = "";
  login.searchParams.set("next", `${pathname}${search}`);
  if (signedIn) login.searchParams.set("error", "forbidden");
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except Next's static assets and image files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
