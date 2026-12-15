-- Rollback of 20261215021253_siwe_wallet_marker_and_wallet_email_guard.sql.
-- Drops the deferred wallet.arena email guard trigger and its function. The
-- backfilled app_metadata.siwe_wallet markers are left in place on purpose:
-- they are inert data that only the verify route reads, and removing them
-- would make the route refuse those owners' email-path sign-in. A second run
-- is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP TRIGGER IF EXISTS guard_wallet_arena_email ON auth.users;
DROP FUNCTION IF EXISTS public.guard_wallet_arena_email();

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'auth.users'::pg_catalog.regclass
      AND trigger_row.tgname = 'guard_wallet_arena_email'
  ) THEN
    RAISE EXCEPTION 'rollback postcheck: guard trigger still present';
  END IF;
END
$postcheck$;

COMMIT;
