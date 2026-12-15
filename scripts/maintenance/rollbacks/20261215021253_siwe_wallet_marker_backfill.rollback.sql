-- Rollback of 20261215021253_siwe_wallet_marker_backfill.sql.
-- Removes app_metadata.siwe_wallet from @wallet.arena accounts whose profile
-- is bound to exactly their own address (the set the migration backfilled).
-- It cannot tell backfilled markers from ones the verify route wrote later,
-- so it removes those too; that is harmless while the profile stays bound,
-- because bound accounts sign in through the wallet_address lookup and never
-- reach the email/marker check. Unbound accounts keep any marker. A second
-- run is a no-op.
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

UPDATE auth.users AS auth_user
SET raw_app_meta_data = auth_user.raw_app_meta_data - 'siwe_wallet'
FROM public.user_profiles AS profile
WHERE profile.id = auth_user.id
  AND pg_catalog.lower(auth_user.email) ~ '^0x[0-9a-f]{40}@wallet\.arena$'
  AND pg_catalog.lower(profile.wallet_address)
    = pg_catalog.split_part(pg_catalog.lower(auth_user.email), '@', 1)
  AND auth_user.raw_app_meta_data ? 'siwe_wallet';

COMMIT;
