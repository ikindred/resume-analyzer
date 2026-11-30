"use client";

import { createBrowserClient } from "@supabase/ssr";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Card, Field, Input, Notice } from "@/components/ui";

interface LoginFormProps {
  /** Where to go after signing in (already sanitized by `safeNextPath`). */
  nextPath: string;
  /** The account signed in but is not on the allowlist. */
  forbidden: boolean;
}

const NOT_CONFIGURED = "Sign-in is not configured: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are missing.";

/** Email + password sign-in against Supabase Auth. Accounts are created by the owner in Supabase. */
export function LoginForm({ nextPath, forbidden }: LoginFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    // Literal references so Next.js inlines the values into the browser bundle.
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) {
      setError(NOT_CONFIGURED);
      return;
    }

    setBusy(true);
    setError(null);
    const { error: authError } = await createBrowserClient(url, key).auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (authError) {
      // One message for every failure: do not reveal whether the email exists.
      setError("Wrong email or password.");
      setBusy(false);
      return;
    }
    router.replace(nextPath);
    router.refresh();
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <Card className="w-full max-w-sm p-6">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent font-display font-bold text-ink"
          >
            iQ
          </span>
          <span className="font-display text-lg font-bold text-fg">ResumeIQ</span>
        </div>
        <h1 className="m-0 mt-5 font-display text-2xl font-bold text-fg">Sign in</h1>
        <p className="mt-1 text-sm text-muted">Applicant data is private. Sign in to continue.</p>

        {forbidden ? (
          <Notice tone="danger" role="alert" className="mt-4">
            This account is not allowed to use ResumeIQ. Sign in with another account.
          </Notice>
        ) : null}

        <form onSubmit={signIn} className="mt-4 flex flex-col gap-3.5">
          <Field label="Email" htmlFor="login-email">
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label="Password" htmlFor="login-password">
            <Input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {error ? (
            <Notice tone="danger" role="alert">
              {error}
            </Notice>
          ) : null}
          <Button type="submit" variant="primary" disabled={busy || !email || !password} className="min-h-12 w-full">
            {busy ? "Signing in…" : "Sign in"}
          </Button>
        </form>
      </Card>
    </main>
  );
}
