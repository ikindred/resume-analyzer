import { NextResponse } from "next/server";
import { LOGIN_PATH } from "@/lib/auth/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/** Ends the session (clears the cookies) and goes back to the login page. POST only: no sign-out by link. */
export async function POST(request: Request) {
  try {
    await createSupabaseServerClient().auth.signOut();
  } catch (err) {
    console.error("[auth][signout]", err);
  }
  return NextResponse.redirect(new URL(LOGIN_PATH, request.url), { status: 303 });
}
