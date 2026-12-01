-- Wallet trader-claim challenges move from Upstash Redis to Postgres (#786).
--
-- Production has no Upstash credentials, so every Hyperliquid/GMX wallet
-- claim failed with 503 before a signature was ever checked. The challenge is
-- the single-use nonce authority for wallet claims; Postgres gives the same
-- guarantees without a second store:
--
--   * nonce is UNIQUE, so one server-issued message maps to one row;
--   * verification reserves the row with one conditional UPDATE
--     (consumed_at IS NULL AND expires_at > now), which PostgreSQL serializes
--     on the row lock, so two concurrent uses cannot both succeed;
--   * a reservation carries a random reservation_token: only its owner may
--     release it (re-open after a failed downstream step) or finalize it
--     (clear the token, after which nothing can re-open the row).
--
-- Browser roles get no access at all: the table is read and written only by
-- the server-side service-role client in lib/services/wallet-verification.ts.
-- RLS is enabled with no policy so a later accidental grant still exposes
-- nothing. Expired rows are deleted per user when that user asks for a new
-- challenge; no cron is added.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '1min';

DO $preflight$
DECLARE
  v_missing_roles text[];
BEGIN
  SELECT pg_catalog.array_agg(required_role ORDER BY required_role)
  INTO v_missing_roles
  FROM pg_catalog.unnest(
    ARRAY['anon', 'authenticated', 'service_role']::text[]
  ) AS required_role
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS role_row
    WHERE role_row.rolname = required_role
  );
  IF v_missing_roles IS NOT NULL THEN
    RAISE EXCEPTION 'wallet claim challenge roles are missing: %', v_missing_roles;
  END IF;

  IF pg_catalog.to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'auth.users must exist before public.wallet_claim_challenges';
  END IF;
END
$preflight$;

CREATE TABLE IF NOT EXISTS public.wallet_claim_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  source text NOT NULL,
  trader_key text NOT NULL,
  nonce text NOT NULL,
  domain text NOT NULL,
  message text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz,
  reservation_token text,
  CONSTRAINT wallet_claim_challenges_nonce_key UNIQUE (nonce),
  CONSTRAINT wallet_claim_challenges_nonce_shape
    CHECK (nonce ~ '^[a-f0-9]{64}$'),
  CONSTRAINT wallet_claim_challenges_ttl
    CHECK (expires_at > issued_at AND expires_at - issued_at <= interval '5 minutes'),
  CONSTRAINT wallet_claim_challenges_token_requires_consumed
    CHECK (reservation_token IS NULL OR consumed_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS wallet_claim_challenges_user_expiry_idx
  ON public.wallet_claim_challenges (user_id, expires_at);

ALTER TABLE public.wallet_claim_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.wallet_claim_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.wallet_claim_challenges TO service_role;

COMMENT ON TABLE public.wallet_claim_challenges IS
  'Single-use, server-issued wallet trader-claim challenges (#786). Service role only; consumed by one conditional UPDATE.';

NOTIFY pgrst, 'reload schema';

COMMIT;
