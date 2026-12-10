-- =============================================================================
-- RLS for `employee_company_transfers` (employee moved to another client company).
--
-- Run this in the Supabase SQL Editor AFTER `npx prisma db push` has created
-- the table. It is not part of prisma/migrations because the database is
-- managed with db push (see prisma/SCHEMA_PATCH.md); the sibling RLS files in
-- this folder and in migrations/*_rls_* are applied the same way.
--
-- The policies mirror `employees` and `employee_workplace_assignments`: pure
-- tenant scope, plus a super-admin bypass. A transfer row holds no medical
-- data — it is the pair of companies, the date, who did it and a free-text
-- note — so there is nothing about its visibility that differs from the
-- employee row it belongs to.
--
-- Note on the note: `notes` is practitioner-authored free text, which is why
-- the HR portal never reads this table. HR learns that an employee is now
-- theirs because `employees.company_id` changed, and the old employer's HR
-- simply stops seeing the person; neither side is shown the transfer's
-- reason or who recorded it.
--
-- Like every RLS policy in this project these are DORMANT until the app
-- connects as `buzomed_app` (prismaApp). The transfer route uses `prisma`
-- (superuser), which bypasses RLS, and enforces the tenant boundary in every
-- query it makes — the policies are the second line of defence, applied now
-- so this table is not the one that gets forgotten when prismaApp is switched
-- on.
--
-- Idempotent: safe to re-run.
-- =============================================================================

ALTER TABLE public.employee_company_transfers ENABLE ROW LEVEL SECURITY;

-- `prisma db push` creates the table as `postgres`; the ALTER DEFAULT
-- PRIVILEGES from the C.1 foundation migration should already have granted
-- these. Repeated explicitly so the table is usable by buzomed_app even if the
-- default privileges were changed or the table was created by another role.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.employee_company_transfers TO buzomed_app;

DROP POLICY IF EXISTS employee_company_transfers_all_super_admin ON public.employee_company_transfers;
CREATE POLICY employee_company_transfers_all_super_admin ON public.employee_company_transfers
  FOR ALL
  USING (app_auth.is_super_admin())
  WITH CHECK (app_auth.is_super_admin());

DROP POLICY IF EXISTS employee_company_transfers_all_tenant_member ON public.employee_company_transfers;
CREATE POLICY employee_company_transfers_all_tenant_member ON public.employee_company_transfers
  FOR ALL
  USING (tenant_id = app_auth.current_tenant_id())
  WITH CHECK (tenant_id = app_auth.current_tenant_id());

-- Verification (expects 2 policies and rowsecurity = true):
--   SELECT relrowsecurity FROM pg_class WHERE relname = 'employee_company_transfers';
--   SELECT policyname FROM pg_policies WHERE tablename = 'employee_company_transfers';
