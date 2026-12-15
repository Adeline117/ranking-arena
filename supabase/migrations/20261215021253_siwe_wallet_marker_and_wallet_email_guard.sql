-- Migration: 20261215021253_siwe_wallet_marker_and_wallet_email_guard.sql
-- Created: 2026-12-15T10:12:53Z
-- Description: SIWE wallet-account ownership marker + @wallet.arena email guard (#1255)
--
-- /api/auth/siwe/verify used to treat any auth user whose email is
-- '<address>@wallet.arena' as the wallet-only account it had created for that
-- address. Ordinary sign-up (public anon key) could register that email
-- first, so the wallet owner's first sign-in got bound into an account the
-- attacker holds the password to. The route now writes
-- app_metadata.siwe_wallet = <signed address> at creation and accepts an
-- email-matched account only when that marker matches. This migration:
--
-- 1. Backfills the marker on existing wallet-only accounts whose profile is
--    already bound to exactly that address (production 2026-12-15, read only:
--    5 such accounts, all bound, raw_app_meta_data = provider/providers only).
--    An address-shaped account whose profile is NOT bound to that address
--    gets no marker: it is exactly what the route must now refuse.
-- 2. Adds a deferred constraint trigger on auth.users that rejects, at
--    commit, any new or changed email in the wallet.arena domain unless the
--    row's raw_app_meta_data.siwe_wallet equals the address in the email,
--    and any pending email change (email_change) into that domain. GoTrue's
--    admin createUser INSERTs the user with provider/providers only and then
--    UPDATEs raw_app_meta_data in the same transaction, so the check must be
--    deferred to commit and must re-read the row; ordinary sign-up and email
--    change cannot set app_metadata, so they are refused.
--
-- Idempotent: re-running changes no row and re-creates the same trigger.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'auth.users is required';
  END IF;
  IF pg_catalog.to_regclass('public.user_profiles') IS NULL THEN
    RAISE EXCEPTION 'public.user_profiles is required';
  END IF;
  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'auth.users'::pg_catalog.regclass
      AND NOT attribute.attisdropped
      AND (
        (attribute.attname = 'email' AND attribute.atttypid IN ('text'::pg_catalog.regtype, 'character varying'::pg_catalog.regtype))
        OR (attribute.attname = 'email_change' AND attribute.atttypid IN ('text'::pg_catalog.regtype, 'character varying'::pg_catalog.regtype))
        OR (attribute.attname = 'raw_app_meta_data' AND attribute.atttypid = 'jsonb'::pg_catalog.regtype)
      )
  ) <> 3 THEN
    RAISE EXCEPTION 'auth.users must have text email, email_change and jsonb raw_app_meta_data';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.user_profiles'::pg_catalog.regclass
      AND attribute.attname = 'wallet_address'
      AND NOT attribute.attisdropped
  ) THEN
    RAISE EXCEPTION 'public.user_profiles.wallet_address is required';
  END IF;
  -- A marker that names a different address than the account's own email
  -- would mean something other than this migration/route wrote it: stop.
  IF EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    WHERE pg_catalog.lower(auth_user.email) ~ '^0x[0-9a-f]{40}@wallet\.arena$'
      AND auth_user.raw_app_meta_data ? 'siwe_wallet'
      AND auth_user.raw_app_meta_data ->> 'siwe_wallet'
        IS DISTINCT FROM pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
  ) THEN
    RAISE EXCEPTION 'an @wallet.arena account carries a siwe_wallet marker for another address';
  END IF;
END
$preflight$;

-- 1. Backfill the ownership marker on wallet-only accounts already bound to
--    exactly their own address.
UPDATE auth.users AS auth_user
SET raw_app_meta_data = COALESCE(auth_user.raw_app_meta_data, '{}'::jsonb)
  || pg_catalog.jsonb_build_object(
    'siwe_wallet',
    pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
  )
FROM public.user_profiles AS profile
WHERE profile.id = auth_user.id
  AND pg_catalog.lower(auth_user.email) ~ '^0x[0-9a-f]{40}@wallet\.arena$'
  AND pg_catalog.lower(profile.wallet_address)
    = pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
  AND auth_user.raw_app_meta_data ->> 'siwe_wallet' IS NULL;

-- 2. Refuse wallet.arena emails that this route did not create.
CREATE OR REPLACE FUNCTION public.guard_wallet_arena_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_email text;
  current_email_change text;
  current_app_meta jsonb;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.email IS NOT DISTINCT FROM OLD.email
    AND NEW.email_change IS NOT DISTINCT FROM OLD.email_change THEN
    RETURN NULL;
  END IF;

  -- Deferred to commit: judge the row as it stands now, after any
  -- same-transaction app_metadata update (GoTrue admin createUser).
  SELECT
    pg_catalog.lower(auth_user.email),
    pg_catalog.lower(auth_user.email_change),
    auth_user.raw_app_meta_data
  INTO current_email, current_email_change, current_app_meta
  FROM auth.users AS auth_user
  WHERE auth_user.id = NEW.id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF COALESCE(current_email_change, '') LIKE '%@wallet.arena' THEN
    RAISE EXCEPTION 'wallet.arena email addresses are reserved for wallet sign-in'
      USING ERRCODE = '23514';
  END IF;

  IF COALESCE(current_email, '') LIKE '%@wallet.arena'
    AND (
      current_email !~ '^0x[0-9a-f]{40}@wallet\.arena$'
      OR current_app_meta ->> 'siwe_wallet'
        IS DISTINCT FROM pg_catalog.split_part(current_email, '@', 1)
    ) THEN
    RAISE EXCEPTION 'wallet.arena email addresses are reserved for wallet sign-in'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.guard_wallet_arena_email() FROM PUBLIC;

DROP TRIGGER IF EXISTS guard_wallet_arena_email ON auth.users;
CREATE CONSTRAINT TRIGGER guard_wallet_arena_email
  AFTER INSERT OR UPDATE OF email, email_change ON auth.users
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_wallet_arena_email();

DO $postcheck$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM auth.users AS auth_user
    JOIN public.user_profiles AS profile ON profile.id = auth_user.id
    WHERE pg_catalog.lower(auth_user.email) ~ '^0x[0-9a-f]{40}@wallet\.arena$'
      AND pg_catalog.lower(profile.wallet_address)
        = pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
      AND auth_user.raw_app_meta_data ->> 'siwe_wallet'
        IS DISTINCT FROM pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
  ) THEN
    RAISE EXCEPTION 'postcheck: a bound wallet-only account is missing its siwe_wallet marker';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'auth.users'::pg_catalog.regclass
      AND trigger_row.tgname = 'guard_wallet_arena_email'
      AND trigger_row.tgconstraint <> 0
      AND trigger_row.tgdeferrable
      AND trigger_row.tginitdeferred
      AND trigger_row.tgfoid = 'public.guard_wallet_arena_email()'::pg_catalog.regprocedure
  ) THEN
    RAISE EXCEPTION 'postcheck: deferred wallet.arena guard trigger is missing';
  END IF;
END
$postcheck$;

COMMIT;
