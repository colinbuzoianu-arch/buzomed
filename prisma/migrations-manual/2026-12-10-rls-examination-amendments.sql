-- =============================================================================
-- RLS for `examination_amendments` (rectification of signed fișe).
--
-- Run this in the Supabase SQL Editor AFTER `npx prisma db push` has created
-- the table. It is not part of prisma/migrations because the database is
-- managed with db push (see prisma/SCHEMA_PATCH.md); the sibling RLS files in
-- this folder and in migrations/*_rls_* are applied the same way.
--
-- The policies mirror `examinations` exactly (20260510065838_rls_policies,
-- section 11): pure tenant scope, plus a super-admin bypass. There is nothing
-- special about an amendment row's visibility — if you can see the
-- examination, you can see how it was corrected, and never across tenants.
--
-- Like every RLS policy in this project these are DORMANT until the app
-- connects as `buzomed_app` (prismaApp). The amend route uses `prisma`
-- (superuser), which bypasses RLS, and enforces the tenant boundary in the
-- query itself — the policies are the second line of defence, applied now so
-- the table is not the one that gets forgotten when prismaApp is switched on.
--
-- Idempotent: safe to re-run.
-- =============================================================================

ALTER TABLE public.examination_amendments ENABLE ROW LEVEL SECURITY;

-- `prisma db push` creates the table as `postgres`; the ALTER DEFAULT
-- PRIVILEGES from the C.1 foundation migration should already have granted
-- these. Repeated explicitly so the table is usable by buzomed_app even if the
-- default privileges were changed or the table was created by another role.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.examination_amendments TO buzomed_app;

DROP POLICY IF EXISTS examination_amendments_all_super_admin ON public.examination_amendments;
CREATE POLICY examination_amendments_all_super_admin ON public.examination_amendments
  FOR ALL
  USING (app_auth.is_super_admin())
  WITH CHECK (app_auth.is_super_admin());

DROP POLICY IF EXISTS examination_amendments_all_tenant_member ON public.examination_amendments;
CREATE POLICY examination_amendments_all_tenant_member ON public.examination_amendments
  FOR ALL
  USING (tenant_id = app_auth.current_tenant_id())
  WITH CHECK (tenant_id = app_auth.current_tenant_id());

-- Verification (expects 2 policies and rowsecurity = true):
--   SELECT relrowsecurity FROM pg_class WHERE relname = 'examination_amendments';
--   SELECT policyname FROM pg_policies WHERE tablename = 'examination_amendments';
