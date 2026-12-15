-- Migration: 20261215021253_siwe_wallet_marker_backfill.sql
-- Created: 2026-12-15T10:12:53Z
-- Description: backfill the SIWE wallet-account ownership marker (#1255)
--
-- /api/auth/siwe/verify used to treat any auth user whose email is
-- '<address>@wallet.arena' as the wallet-only account it had created for that
-- address. Ordinary sign-up (public anon key) could register that email
-- first, so the wallet owner's first sign-in got bound into an account the
-- attacker holds the password to. The route now writes
-- app_metadata.siwe_wallet = <signed address> at creation and accepts an
-- email-matched account only when that marker matches; users cannot write
-- app_metadata, so that check alone closes the hijack.
--
-- This migration only backfills the marker on existing wallet-only accounts
-- whose profile is already bound to exactly that address (production
-- 2026-12-15, read only: 5 such accounts, all bound, raw_app_meta_data =
-- provider/providers only). An address-shaped account whose profile is NOT
-- bound to that address gets no marker: it is exactly what the route must
-- refuse. Bound accounts sign in through the wallet_address lookup, so the
-- backfill is safe to apply before or after the route release.
--
-- No trigger, function, grant or schema change. Idempotent: a second run
-- changes no row.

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
        OR (attribute.attname = 'raw_app_meta_data' AND attribute.atttypid = 'jsonb'::pg_catalog.regtype)
      )
  ) <> 2 THEN
    RAISE EXCEPTION 'auth.users must have text email and jsonb raw_app_meta_data';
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
END
$postcheck$;

COMMIT;
