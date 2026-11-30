-- ResumeIQ: row level security on every app table (hosting on Supabase).
-- Supabase serves the `public` schema over an HTTP API (PostgREST) to anyone holding the anon key, and
-- these tables hold applicant data (RA 10173). With RLS on and NO policies that API sees nothing.
-- The app connects over plain Postgres as the table owner, which bypasses RLS, so nothing changes for
-- it. On any other Postgres this is harmless for the same reason.
-- Tables added by later migrations need their own ENABLE ROW LEVEL SECURITY.

DO $$
DECLARE
  t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
