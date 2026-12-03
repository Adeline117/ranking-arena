-- Rollback for 20261203110711_bitfinex_numeric_pagination_kind.sql (#881):
-- restore bitfinex pagination_kind 'numeric' -> NULL, only from the exact
-- value the migration set and only while bitfinex is still shadow. Every
-- bitfinex Tier-A run then fails before any request again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $$
DECLARE
  current_kind text;
  current_mode text;
BEGIN
  SELECT pagination_kind, serving_mode INTO current_kind, current_mode
  FROM arena.sources
  WHERE slug = 'bitfinex'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'bitfinex source row is missing';
  END IF;
  IF current_kind IS DISTINCT FROM 'numeric' THEN
    RAISE EXCEPTION 'bitfinex pagination_kind is %, expected numeric; refusing', current_kind;
  END IF;
  IF current_mode IS DISTINCT FROM 'shadow' THEN
    RAISE EXCEPTION 'bitfinex serving_mode is %, expected shadow; refusing', current_mode;
  END IF;
  UPDATE arena.sources SET pagination_kind = NULL WHERE slug = 'bitfinex';
END
$$;
COMMIT;
