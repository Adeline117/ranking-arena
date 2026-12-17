-- Rollback of 20261216221541_drop_dead_market_tables_and_functions.sql.
-- Recreates the four market tables (columns, defaults, checks, keys, indexes,
-- comments, RLS and the one public-read policy each), their grants as they
-- were in production on 2026-12-17, and the three dropped functions with the
-- exact bodies and execute grants read from production that day.
--
-- Data is not in this file. Restore it afterwards from the private backup
-- taken before the drop (tables.dump, sha256
-- 98f9cbf045de89c70a4a123b3674c59e0f659e22b85b9ea355c9fb8eba4aa40a):
--   pg_restore --data-only --no-owner -d "$DIRECT_URL" \
--     -t funding_rates -t open_interest -t market_benchmarks -t market_conditions tables.dump
--
-- Refuses if any of the tables or functions already exists (nothing to roll
-- back, or a partial state that needs a human).
-- Not a migration: applied by hand only inside an owner-approved window.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.funding_rates') IS NOT NULL
     OR pg_catalog.to_regclass('public.open_interest') IS NOT NULL
     OR pg_catalog.to_regclass('public.market_benchmarks') IS NOT NULL
     OR pg_catalog.to_regclass('public.market_conditions') IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname IN ('get_latest_funding_rates', 'get_latest_open_interest', 'get_data_gap_summary')
     ) THEN
    RAISE EXCEPTION 'a market table or function already exists; nothing to roll back';
  END IF;
END
$preflight$;


CREATE TABLE public.funding_rates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    platform text NOT NULL,
    symbol text NOT NULL,
    funding_rate numeric(12,8) NOT NULL,
    funding_time timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

COMMENT ON TABLE public.funding_rates IS 'Perpetual futures funding rates by platform and symbol';

CREATE TABLE public.market_benchmarks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    symbol text NOT NULL,
    date date NOT NULL,
    open_price numeric(20,8),
    high_price numeric(20,8),
    low_price numeric(20,8),
    close_price numeric(20,8) NOT NULL,
    volume numeric(30,8),
    daily_return_pct numeric(10,6),
    created_at timestamp with time zone DEFAULT now()
);

COMMENT ON TABLE public.market_benchmarks IS 'Daily OHLCV data for BTC/ETH used in correlation calculations';

CREATE TABLE public.market_conditions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    symbol text NOT NULL,
    date date NOT NULL,
    condition text NOT NULL,
    volatility_regime text,
    trend_strength numeric(5,2),
    rsi_14 numeric(5,2),
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT market_conditions_condition_check CHECK ((condition = ANY (ARRAY['bull'::text, 'bear'::text, 'sideways'::text]))),
    CONSTRAINT market_conditions_volatility_regime_check CHECK ((volatility_regime = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'extreme'::text])))
);

COMMENT ON TABLE public.market_conditions IS 'Derived market condition classifications';

CREATE TABLE public.open_interest (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    platform text NOT NULL,
    symbol text NOT NULL,
    open_interest_usd numeric(20,2) NOT NULL,
    open_interest_contracts numeric(20,8),
    "timestamp" timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now()
);

COMMENT ON TABLE public.open_interest IS 'Open interest data by platform and symbol';

ALTER TABLE ONLY public.funding_rates
    ADD CONSTRAINT funding_rates_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.funding_rates
    ADD CONSTRAINT funding_rates_platform_symbol_funding_time_key UNIQUE (platform, symbol, funding_time);

ALTER TABLE ONLY public.market_benchmarks
    ADD CONSTRAINT market_benchmarks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.market_benchmarks
    ADD CONSTRAINT market_benchmarks_symbol_date_key UNIQUE (symbol, date);

ALTER TABLE ONLY public.market_conditions
    ADD CONSTRAINT market_conditions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.market_conditions
    ADD CONSTRAINT market_conditions_symbol_date_key UNIQUE (symbol, date);

ALTER TABLE ONLY public.open_interest
    ADD CONSTRAINT open_interest_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.open_interest
    ADD CONSTRAINT open_interest_platform_symbol_timestamp_key UNIQUE (platform, symbol, "timestamp");

CREATE INDEX idx_funding_rates_time ON public.funding_rates USING btree (funding_time DESC);

CREATE INDEX idx_market_benchmarks_date ON public.market_benchmarks USING btree (date DESC);

CREATE INDEX idx_open_interest_timestamp ON public.open_interest USING btree ("timestamp" DESC);

CREATE POLICY "Public read funding_rates" ON public.funding_rates FOR SELECT USING (true);

CREATE POLICY "Public read market_benchmarks" ON public.market_benchmarks FOR SELECT USING (true);

CREATE POLICY "Public read market_conditions" ON public.market_conditions FOR SELECT USING (true);

CREATE POLICY "Public read open_interest" ON public.open_interest FOR SELECT USING (true);

ALTER TABLE public.funding_rates ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.market_benchmarks ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.market_conditions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.open_interest ENABLE ROW LEVEL SECURITY;


GRANT ALL ON TABLE public.funding_rates TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.open_interest TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.market_benchmarks TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.market_conditions TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_data_gap_summary(p_max_age_hours integer DEFAULT 48)
 RETURNS TABLE(source text, gap_count bigint, avg_gap_hours numeric, max_gap_hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RETURN QUERY
  WITH served AS MATERIALIZED (
    SELECT
      ranked.source,
      ranked.source_trader_id,
      MAX(freshness.recorded_at) AS last_published
    FROM public.public_ranked_leaderboard AS ranked
    JOIN public.leaderboard_source_freshness AS freshness
      ON freshness.season_id = ranked.season_id
     AND freshness.source = ranked.source
    GROUP BY ranked.source, ranked.source_trader_id
  ),
  trader_gaps AS (
    SELECT
      ts.source,
      MAX(served.last_published) AS last_published
    FROM public.trader_sources AS ts
    LEFT JOIN served
      ON served.source = ts.source
     AND served.source_trader_id = ts.source_trader_id
    WHERE ts.source NOT IN (
      'perpetual_protocol', 'whitebit', 'bitmart', 'btse',
      'vertex', 'apex_pro', 'rabbitx', 'bitget_spot', 'web3_bot', 'lbank'
    )
    GROUP BY ts.source, ts.source_trader_id
    HAVING MAX(served.last_published) IS NULL
       OR MAX(served.last_published) < NOW() - make_interval(hours => p_max_age_hours)
  )
  SELECT
    tg.source,
    COUNT(*)::BIGINT AS gap_count,
    ROUND(AVG(EXTRACT(EPOCH FROM (NOW() - COALESCE(tg.last_published, '2020-01-01'::timestamptz))) / 3600), 1) AS avg_gap_hours,
    ROUND(MAX(EXTRACT(EPOCH FROM (NOW() - COALESCE(tg.last_published, '2020-01-01'::timestamptz))) / 3600), 1) AS max_gap_hours
  FROM trader_gaps AS tg
  GROUP BY tg.source
  ORDER BY gap_count DESC;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.get_latest_funding_rates()
 RETURNS TABLE(platform text, symbol text, funding_rate numeric, funding_time timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT DISTINCT ON (platform, symbol)
    platform, symbol, funding_rate, funding_time
  FROM funding_rates
  ORDER BY platform, symbol, funding_time DESC;
$function$
;
CREATE OR REPLACE FUNCTION public.get_latest_open_interest()
 RETURNS TABLE(platform text, symbol text, open_interest_usd numeric, open_interest_contracts numeric, "timestamp" timestamp with time zone)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT DISTINCT ON (platform, symbol)
    platform, symbol, open_interest_usd, open_interest_contracts, timestamp
  FROM open_interest
  ORDER BY platform, symbol, timestamp DESC;
$function$
;

GRANT EXECUTE ON FUNCTION public.get_latest_funding_rates() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_latest_open_interest() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_data_gap_summary(integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
