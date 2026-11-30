-- Restore the browser-role quarantine of the two notification-preference
-- columns of public.user_profiles after Claim Phase B.
--
-- 20260816130000_quarantine_v1_trader_alert_browser_mutations.sql (predeploy,
-- live) removed every direct browser INSERT/UPDATE path to
-- notify_trader_events and email_digest: opt-out writes go through the
-- authenticated API route's checked service client. Claim Phase B,
-- 20260803214000_trader_claim_v2_cutover.sql, was written before it and was
-- never applied; applied now (2026-11-30, #432) it rebuilds the authenticated
-- UPDATE column list from its own older safe list, which still names both
-- columns, and so re-grants them. This file revokes them again. It changes no
-- other grant, no row and no function.
--
-- Apply right after 20260803214000; the preflight refuses before it. Applied
-- twice it changes nothing.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.user_profiles') IS NULL THEN
    RAISE EXCEPTION 'public.user_profiles is missing';
  END IF;

  IF pg_catalog.to_regprocedure(
       'public.guard_user_profile_trader_identity_v1()'
     ) IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_trigger AS trigger_row
       WHERE trigger_row.tgrelid = 'public.user_profiles'::pg_catalog.regclass
         AND trigger_row.tgname = 'user_profile_trader_identity_v1_guard'
         AND NOT trigger_row.tgisinternal
     ) THEN
    RAISE EXCEPTION
      'apply after 20260803214000_trader_claim_v2_cutover.sql: its profile identity guard is not installed';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.user_profiles'::pg_catalog.regclass
      AND attribute.attname IN ('notify_trader_events', 'email_digest')
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  ) <> 2 THEN
    RAISE EXCEPTION 'user_profiles notification-preference columns are missing';
  END IF;

  IF pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Supabase API roles are missing';
  END IF;
END
$preflight$;

-- Same statements as 20260816130000 for these two columns.
REVOKE INSERT (notify_trader_events, email_digest),
  UPDATE (notify_trader_events, email_digest),
  REFERENCES (notify_trader_events, email_digest)
  ON TABLE public.user_profiles
  FROM PUBLIC, anon, authenticated;

GRANT INSERT (notify_trader_events, email_digest),
  UPDATE (notify_trader_events, email_digest)
  ON TABLE public.user_profiles
  TO service_role;

DO $postflight$
DECLARE
  v_role text;
  v_column text;
  v_privilege text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated']::text[] LOOP
    FOREACH v_column IN ARRAY ARRAY['notify_trader_events', 'email_digest']::text[] LOOP
      FOREACH v_privilege IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES']::text[] LOOP
        IF pg_catalog.has_column_privilege(
             v_role, 'public.user_profiles', v_column, v_privilege
           ) THEN
          RAISE EXCEPTION '% still has % on user_profiles.%',
            v_role, v_privilege, v_column;
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;

  FOREACH v_column IN ARRAY ARRAY['notify_trader_events', 'email_digest']::text[] LOOP
    IF NOT pg_catalog.has_column_privilege(
         'service_role', 'public.user_profiles', v_column, 'UPDATE'
       ) THEN
      RAISE EXCEPTION 'service_role lost UPDATE on user_profiles.%', v_column;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
