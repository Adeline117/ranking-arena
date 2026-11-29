-- Migration: 20261128211446_derived_leaderboard_evidence_ledger.sql
-- Description: Append-only evidence for derived leaderboard snapshots and the
--   SECURITY DEFINER RPC that records it (#616, step 2 of 4).
--
-- Why: a source with one native board window gets its other windows from
--   Tier-B profile stats (worker/src/ingest/processors/derive-boards.ts,
--   published by publishDerivedLeaderboardSnapshot in
--   lib/ingest/serving/publish.ts with is_derived = true and
--   raw_object_id = NULL). Owner decision (#616): a derived board is served
--   only with a verifiable evidence chain (spec docs/ARENA_REBUILD_SPEC.md §0:
--   derived values carry provenance, unproven values are NULL). Today a
--   derived board has no attempt-bound evidence at all, so rank publication
--   (public.rank_publication_trust_evidence, called by
--   lib/rankings/publication/publish-season.ts readUntrustedSources) isolates
--   the whole source: btcc_futures 7D/90D and okx_futures / okx_spot 7D/30D.
--   Step 1 (20261128180606) registered their profile capture contracts. This
--   step gives a derived board a place to record, per entry, the complete
--   profile capture that proves its headline values, and an RPC that refuses
--   any record the database cannot prove. It changes no reader: step 3 teaches
--   rank_publication_trust_evidence / publication_score_rows_json to accept a
--   recorded derived board; step 4 makes the worker call this RPC.
--
-- Objects:
-- * arena.derived_leaderboard_evidence: one row per derived snapshot: the
--   evidence contract, the native cohort snapshots the eligibility came from,
--   the sort metric and the eligible (cohort) size.
-- * arena.derived_leaderboard_entry_evidence: one row per derived board entry:
--   the complete profile acquisition outcome (arena.profile_acquisition_outcomes
--   of 20261116215328, key attempt_seq) and the headline metrics it proves.
--   Both are append-only and RPC-owned (trigger rejects any INSERT outside the
--   RPC, every UPDATE / DELETE and TRUNCATE), RLS on, no grant but SELECT to
--   service_role; the same shape as the profile ledger of 20261116215328.
-- * arena.record_derived_leaderboard_evidence(...): checks, inside the call,
--   that the snapshot is a passed derived-only board; that every cohort id is
--   a passed native board of the same source, one per native timeframe, no
--   newer than the board and inside the 72 h cohort bound
--   (lib/ingest/native-cohort.ts), and trust_bound under the existing native
--   rule (it calls public.rank_publication_trust_evidence, unchanged); that
--   the evidence covers exactly the board's entries and its header count;
--   that each trader is in the cohort (rank <= sources.deep_profile_topn, as
--   native-cohort.ts selects it); that each entry names a COMPLETE profile
--   outcome of the same source, trader and timeframe whose attested manifest
--   value equals every non-NULL headline value of the entry, started within
--   the derived max age (sources.meta.derived_stats_max_age_hours, default
--   48 h) before the board and finished before it; and that the board is
--   ranked by the source's derived sort metric. A replay with identical
--   arguments is a no-op; different arguments raise.
--
-- snapshot_id is a soft reference (no foreign key to
--   arena.leaderboard_snapshots), like raw_object_id there: both snapshot
--   cleanups delete superseded snapshot headers
--   (arena.prune_leaderboard_snapshots of 20261113110021 and
--   arena.trust_evidence_retention_step of 20261118135918) and neither knows
--   this table, so a RESTRICT edge would make either fail on the first aged
--   derived board, and a CASCADE edge would delete append-only evidence. The
--   RPC proves the snapshot exists when it records; a reader joins it the way
--   rank_publication_trust_evidence joins its boards (missing = untrusted).
--   It also keeps arena.leaderboard_snapshots, which the worker startup gate
--   pins (worker/src/ingest/attempt-bound-capture-readiness.ts
--   target_trigger_tables / business_tables), entirely untouched: no trigger,
--   column, constraint, grant or foreign-key edge on it. The two foreign keys
--   this adds point at arena.traders and arena.profile_acquisition_outcomes,
--   neither of which that gate pins.
--
-- POSTDEPLOY, after 20261128180606 (the three contracts must exist) and
--   20261118144144 (the trust body it calls). Inert for every deployed worker:
--   nothing calls the RPC and no reader consults the tables until steps 3/4.
--
-- Rollback: scripts/maintenance/rollbacks/20261128211446_derived_leaderboard_evidence_ledger.rollback.sql
--   (only while no evidence is recorded).
--
-- Generated only; not applied to any environment.

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '2min';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $preflight$
DECLARE
  v_sha256 text;
BEGIN
  IF pg_catalog.to_regclass('arena.sources') IS NULL
     OR pg_catalog.to_regclass('arena.traders') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_snapshots') IS NULL
     OR pg_catalog.to_regclass('arena.leaderboard_entries') IS NULL
     OR pg_catalog.to_regclass('arena.profile_capture_contracts') IS NULL
     OR pg_catalog.to_regclass('arena.profile_acquisition_attempts') IS NULL
     OR pg_catalog.to_regclass('arena.profile_acquisition_outcomes') IS NULL
     OR pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])') IS NULL
     OR pg_catalog.to_regrole('service_role') IS NULL
     OR pg_catalog.to_regrole('anon') IS NULL
     OR pg_catalog.to_regrole('authenticated') IS NULL THEN
    RAISE EXCEPTION
      'derived leaderboard evidence requires the profile ledger (20261116215328) and rank publication trust (20261118144144)';
  END IF;

  IF pg_catalog.to_regclass('arena.derived_leaderboard_evidence') IS NOT NULL
     OR pg_catalog.to_regclass('arena.derived_leaderboard_entry_evidence') IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)'
        ) IS NOT NULL
     OR pg_catalog.to_regprocedure(
          'arena.reject_direct_derived_leaderboard_evidence_mutation()'
        ) IS NOT NULL THEN
    RAISE EXCEPTION 'derived leaderboard evidence already exists';
  END IF;

  -- The RPC calls the native trust rule as reviewed in 20261118144144.
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(function_row.prosrc, 'UTF8')), 'hex')
  INTO STRICT v_sha256
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid =
        pg_catalog.to_regprocedure('public.rank_publication_trust_evidence(bigint[])');
  IF v_sha256 <> 'a2ab3a86ac64f10c86f0a2e6af640c97b7af1b7ebf0e668581270033dfe93ed5' THEN
    RAISE EXCEPTION
      'rank_publication_trust_evidence is not the reviewed 20261118144144 body: %', v_sha256;
  END IF;

  -- The entry foreign key targets the outcome key: attempt_seq alone.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid = 'arena.profile_acquisition_outcomes'::pg_catalog.regclass
      AND constraint_row.contype = 'p'
      AND constraint_row.conkey = ARRAY[(
        SELECT attribute.attnum
        FROM pg_catalog.pg_attribute AS attribute
        WHERE attribute.attrelid = 'arena.profile_acquisition_outcomes'::pg_catalog.regclass
          AND attribute.attname = 'attempt_seq'
          AND NOT attribute.attisdropped
      )]::smallint[]
  ) THEN
    RAISE EXCEPTION 'arena.profile_acquisition_outcomes is not keyed by attempt_seq';
  END IF;

  -- The outcomes it cites are the append-only ledger of 20261116215328.
  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgrelid = 'arena.profile_acquisition_outcomes'::pg_catalog.regclass
      AND trigger_row.tgname IN (
        'profile_acquisition_outcomes_reject_direct_row_mutation',
        'profile_acquisition_outcomes_reject_truncate'
      )
      AND trigger_row.tgenabled = 'O'
      AND NOT trigger_row.tgisinternal
  ) <> 2 THEN
    RAISE EXCEPTION 'arena.profile_acquisition_outcomes is not the append-only ledger of 20261116215328';
  END IF;

  -- Step 1 (20261128180606): the three derived-board sources are registered
  -- for pnl and roi at 7/30/90.
  IF (
    SELECT pg_catalog.count(DISTINCT source.slug)
    FROM arena.profile_capture_contracts AS contract
    JOIN arena.sources AS source ON source.id = contract.source_id
    WHERE source.slug IN ('btcc_futures', 'okx_futures', 'okx_spot')
      AND contract.attestable_metrics @> ARRAY['pnl', 'roi']::text[]
      AND contract.timeframes @> ARRAY[7, 30, 90]::smallint[]
  ) <> 3 THEN
    RAISE EXCEPTION
      'derived leaderboard evidence requires the btcc_futures / okx_futures / okx_spot profile contracts (20261128180606)';
  END IF;
END
$preflight$;

CREATE TABLE arena.derived_leaderboard_evidence (
  -- Soft reference to arena.leaderboard_snapshots(id); see the header.
  snapshot_id bigint PRIMARY KEY,
  contract text NOT NULL,
  cohort_snapshot_ids bigint[] NOT NULL,
  sort_metric text NOT NULL,
  eligible_count integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT derived_leaderboard_evidence_snapshot CHECK (snapshot_id > 0),
  CONSTRAINT derived_leaderboard_evidence_contract CHECK (
    contract = 'arena.ingest.derived-leaderboard-evidence@1'
  ),
  CONSTRAINT derived_leaderboard_evidence_cohort CHECK (
    pg_catalog.cardinality(cohort_snapshot_ids) BETWEEN 1 AND 3
    AND pg_catalog.array_position(cohort_snapshot_ids, NULL) IS NULL
  ),
  CONSTRAINT derived_leaderboard_evidence_sort_metric CHECK (
    sort_metric IN ('roi', 'pnl', 'win_rate')
  ),
  CONSTRAINT derived_leaderboard_evidence_eligible_count CHECK (eligible_count > 0)
);

COMMENT ON TABLE arena.derived_leaderboard_evidence IS
  'Append-only, RPC-owned (arena.record_derived_leaderboard_evidence) evidence header of a derived leaderboard snapshot: the trust-bound native cohort boards its eligibility came from. snapshot_id is a soft reference to arena.leaderboard_snapshots.';

CREATE TABLE arena.derived_leaderboard_entry_evidence (
  snapshot_id bigint NOT NULL
    REFERENCES arena.derived_leaderboard_evidence(snapshot_id) ON DELETE RESTRICT,
  trader_id bigint NOT NULL
    REFERENCES arena.traders(id) ON DELETE RESTRICT,
  profile_attempt_seq bigint NOT NULL
    REFERENCES arena.profile_acquisition_outcomes(attempt_seq) ON DELETE RESTRICT,
  metrics text[] NOT NULL,
  PRIMARY KEY (snapshot_id, trader_id),
  CONSTRAINT derived_leaderboard_entry_evidence_metrics CHECK (
    pg_catalog.cardinality(metrics) > 0
    AND metrics <@ ARRAY['pnl', 'roi', 'win_rate']::text[]
    AND pg_catalog.array_position(metrics, NULL) IS NULL
  )
);

CREATE INDEX idx_derived_leaderboard_entry_evidence_attempt
  ON arena.derived_leaderboard_entry_evidence (profile_attempt_seq);
CREATE INDEX idx_derived_leaderboard_entry_evidence_trader
  ON arena.derived_leaderboard_entry_evidence (trader_id);

COMMENT ON TABLE arena.derived_leaderboard_entry_evidence IS
  'Append-only, RPC-owned: per derived board entry, the complete profile acquisition outcome whose manifest values equal the entry''s non-NULL headline metrics (sorted in metrics).';

CREATE FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'INSERT'
     AND TG_TABLE_NAME IN ('derived_leaderboard_evidence', 'derived_leaderboard_entry_evidence')
     AND pg_catalog.current_setting('arena.derived_leaderboard_evidence_mutation_path', true)
       = 'record_derived_leaderboard_evidence' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'derived leaderboard evidence is append-only and RPC-owned (% %)',
    TG_OP, TG_TABLE_NAME
    USING ERRCODE = '42501';
END
$function$;

CREATE TRIGGER derived_leaderboard_evidence_reject_direct_row_mutation
BEFORE INSERT OR UPDATE OR DELETE ON arena.derived_leaderboard_evidence
FOR EACH ROW EXECUTE FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation();

CREATE TRIGGER derived_leaderboard_evidence_reject_truncate
BEFORE TRUNCATE ON arena.derived_leaderboard_evidence
FOR EACH STATEMENT EXECUTE FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation();

CREATE TRIGGER derived_leaderboard_entry_evidence_reject_direct_row_mutation
BEFORE INSERT OR UPDATE OR DELETE ON arena.derived_leaderboard_entry_evidence
FOR EACH ROW EXECUTE FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation();

CREATE TRIGGER derived_leaderboard_entry_evidence_reject_truncate
BEFORE TRUNCATE ON arena.derived_leaderboard_entry_evidence
FOR EACH STATEMENT EXECUTE FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation();

CREATE FUNCTION arena.record_derived_leaderboard_evidence(
  p_snapshot_id bigint,
  p_contract text,
  p_cohort_snapshot_ids bigint[],
  p_sort_metric text,
  p_entries jsonb
)
RETURNS TABLE (
  recorded_snapshot_id bigint,
  recorded_eligible_count integer,
  recorded_entry_count integer,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  -- derived-leaderboard-evidence-record@1
  c_contract constant text := 'arena.ingest.derived-leaderboard-evidence@1';
  -- derive-boards.ts DEFAULT_MAX_STAT_AGE_HOURS
  c_default_max_age_hours constant numeric := 48;
  -- native-cohort.ts NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS
  c_cohort_max_age constant interval := interval '72 hours';
  v_snapshot arena.leaderboard_snapshots%ROWTYPE;
  v_source arena.sources%ROWTYPE;
  v_existing arena.derived_leaderboard_evidence%ROWTYPE;
  v_cohort bigint[];
  v_entries jsonb;
  v_entry_count integer;
  v_board_count integer;
  v_eligible integer;
  v_native integer[];
  v_sort text;
  v_max_age_raw jsonb;
  v_max_age_hours numeric;
  v_failure text;
  v_untrusted text;
  v_row record;
  v_expected_metrics text[];
  v_metric text;
  v_headline numeric;
  v_manifest_value jsonb;
BEGIN
  -- 1. Argument shape.
  IF p_snapshot_id IS NULL OR p_snapshot_id <= 0 THEN
    RAISE EXCEPTION 'derived evidence snapshot id is required' USING ERRCODE = '22023';
  END IF;
  IF p_contract IS DISTINCT FROM c_contract THEN
    RAISE EXCEPTION 'derived evidence contract % is not %', p_contract, c_contract
      USING ERRCODE = '22023';
  END IF;
  IF p_sort_metric IS NULL OR p_sort_metric NOT IN ('roi', 'pnl', 'win_rate') THEN
    RAISE EXCEPTION 'derived evidence sort metric % is not roi, pnl or win_rate', p_sort_metric
      USING ERRCODE = '22023';
  END IF;
  IF p_cohort_snapshot_ids IS NULL
     OR pg_catalog.cardinality(p_cohort_snapshot_ids) NOT BETWEEN 1 AND 3
     OR pg_catalog.array_position(p_cohort_snapshot_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_cohort_snapshot_ids) <> (
          SELECT pg_catalog.count(DISTINCT cohort.id)
          FROM pg_catalog.unnest(p_cohort_snapshot_ids) AS cohort(id)
        ) THEN
    RAISE EXCEPTION 'derived evidence cohort must be 1 to 3 distinct native snapshot ids'
      USING ERRCODE = '22023';
  END IF;
  v_cohort := ARRAY(
    SELECT cohort.id FROM pg_catalog.unnest(p_cohort_snapshot_ids) AS cohort(id) ORDER BY cohort.id
  );

  IF pg_catalog.jsonb_typeof(p_entries) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'derived evidence entries must be a non-empty array' USING ERRCODE = '22023';
  END IF;
  SELECT item.ordinality INTO v_failure
  FROM pg_catalog.jsonb_array_elements(p_entries) WITH ORDINALITY AS item(value, ordinality)
  WHERE pg_catalog.jsonb_typeof(item.value) IS DISTINCT FROM 'object'
     OR (SELECT pg_catalog.array_agg(key.name ORDER BY key.name)
         FROM pg_catalog.jsonb_object_keys(item.value) AS key(name))
        IS DISTINCT FROM ARRAY['metrics', 'profile_attempt_seq', 'trader_id']::text[]
     OR pg_catalog.jsonb_typeof(item.value->'trader_id') IS DISTINCT FROM 'number'
     OR item.value->>'trader_id' !~ '^[1-9][0-9]{0,17}$'
     OR pg_catalog.jsonb_typeof(item.value->'profile_attempt_seq') IS DISTINCT FROM 'number'
     OR item.value->>'profile_attempt_seq' !~ '^[1-9][0-9]{0,17}$'
     OR pg_catalog.jsonb_typeof(item.value->'metrics') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(item.value->'metrics') = 0
     OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(item.value->'metrics') AS metric(value)
          WHERE pg_catalog.jsonb_typeof(metric.value) IS DISTINCT FROM 'string'
             OR metric.value #>> '{}' NOT IN ('roi', 'pnl', 'win_rate')
        )
     OR pg_catalog.jsonb_array_length(item.value->'metrics') <> (
          SELECT pg_catalog.count(DISTINCT metric.value)
          FROM pg_catalog.jsonb_array_elements_text(item.value->'metrics') AS metric(value)
        )
  ORDER BY item.ordinality
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION
      'derived evidence entry % must be {trader_id, profile_attempt_seq, metrics} with distinct roi/pnl/win_rate metrics',
      v_failure
      USING ERRCODE = '22023';
  END IF;

  -- Canonical form: entries by trader, metrics sorted.
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'trader_id', (item.value->>'trader_id')::bigint,
             'profile_attempt_seq', (item.value->>'profile_attempt_seq')::bigint,
             'metrics', (
               SELECT pg_catalog.jsonb_agg(metric.value ORDER BY metric.value)
               FROM pg_catalog.jsonb_array_elements_text(item.value->'metrics') AS metric(value)
             )
           )
           ORDER BY (item.value->>'trader_id')::bigint
         ),
         pg_catalog.count(*),
         pg_catalog.count(DISTINCT (item.value->>'trader_id')::bigint)
  INTO v_entries, v_entry_count, v_board_count
  FROM pg_catalog.jsonb_array_elements(p_entries) AS item(value);
  IF v_entry_count <> v_board_count THEN
    RAISE EXCEPTION 'derived evidence names a trader more than once' USING ERRCODE = '22023';
  END IF;

  -- One recorder per snapshot at a time.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('arena.derived-leaderboard-evidence:' || p_snapshot_id::text, 0)
  );

  -- 2. Replay: identical arguments are a no-op, anything else is refused.
  SELECT * INTO v_existing
  FROM arena.derived_leaderboard_evidence AS evidence
  WHERE evidence.snapshot_id = p_snapshot_id;
  IF FOUND THEN
    IF v_existing.contract = p_contract
       AND v_existing.cohort_snapshot_ids = v_cohort
       AND v_existing.sort_metric = p_sort_metric
       AND v_entries = (
         SELECT pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_build_object(
                    'trader_id', recorded.trader_id,
                    'profile_attempt_seq', recorded.profile_attempt_seq,
                    'metrics', pg_catalog.to_jsonb(recorded.metrics)
                  )
                  ORDER BY recorded.trader_id
                )
         FROM arena.derived_leaderboard_entry_evidence AS recorded
         WHERE recorded.snapshot_id = p_snapshot_id
       ) THEN
      recorded_snapshot_id := p_snapshot_id;
      recorded_eligible_count := v_existing.eligible_count;
      recorded_entry_count := v_entry_count;
      replayed := true;
      RETURN NEXT;
      RETURN;
    END IF;
    RAISE EXCEPTION 'derived evidence for snapshot % is already recorded with different arguments',
      p_snapshot_id
      USING ERRCODE = '23505';
  END IF;

  -- 3. The target is a passed derived-only board.
  SELECT * INTO v_snapshot
  FROM arena.leaderboard_snapshots AS snapshot
  WHERE snapshot.id = p_snapshot_id
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'derived evidence snapshot % does not exist', p_snapshot_id
      USING ERRCODE = '22023';
  END IF;
  IF NOT v_snapshot.is_derived OR v_snapshot.raw_object_id IS NOT NULL THEN
    RAISE EXCEPTION 'snapshot % is not a derived board', p_snapshot_id USING ERRCODE = '22023';
  END IF;
  IF NOT v_snapshot.count_check_passed THEN
    RAISE EXCEPTION 'derived snapshot % did not pass its count check', p_snapshot_id
      USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT v_source FROM arena.sources AS source WHERE source.id = v_snapshot.source_id;
  IF NOT (v_snapshot.timeframe = ANY (v_source.timeframes_derived))
     OR v_snapshot.timeframe = ANY (v_source.timeframes_native) THEN
    RAISE EXCEPTION 'snapshot % timeframe % is not a declared derived-only timeframe of %',
      p_snapshot_id, v_snapshot.timeframe, v_source.slug
      USING ERRCODE = '22023';
  END IF;

  -- The sort metric and max age the worker reads from the source
  -- (derive-boards.ts SORT_COLUMNS / derived_stats_max_age_hours).
  v_sort := CASE
    WHEN v_source.meta->>'derived_board_sort' IN ('roi', 'pnl', 'win_rate')
      THEN v_source.meta->>'derived_board_sort'
    ELSE 'roi'
  END;
  IF p_sort_metric <> v_sort THEN
    RAISE EXCEPTION 'derived evidence sort metric % is not the % sort of %',
      p_sort_metric, v_sort, v_source.slug
      USING ERRCODE = '22023';
  END IF;
  v_max_age_raw := v_source.meta->'derived_stats_max_age_hours';
  IF v_max_age_raw IS NULL OR pg_catalog.jsonb_typeof(v_max_age_raw) = 'null' THEN
    v_max_age_hours := c_default_max_age_hours;
  ELSIF (pg_catalog.jsonb_typeof(v_max_age_raw) = 'number'
         OR (pg_catalog.jsonb_typeof(v_max_age_raw) = 'string'
             AND v_max_age_raw #>> '{}' ~ '^[0-9]{1,6}(\.[0-9]{1,6})?$'))
        AND (v_max_age_raw #>> '{}')::numeric >= 0 THEN
    -- Number(x) || 48: zero means the default.
    v_max_age_hours := NULLIF((v_max_age_raw #>> '{}')::numeric, 0);
    v_max_age_hours := COALESCE(v_max_age_hours, c_default_max_age_hours);
  ELSE
    RAISE EXCEPTION '% derived_stats_max_age_hours % is not a non-negative number',
      v_source.slug, v_max_age_raw
      USING ERRCODE = '22023';
  END IF;

  -- 4. The cohort: one passed, non-derived board per native timeframe of the
  -- same source, no newer than the derived board and inside the 72 h bound.
  PERFORM 1
  FROM arena.leaderboard_snapshots AS cohort
  WHERE cohort.id = ANY (v_cohort)
  FOR KEY SHARE;
  SELECT requested.id::text || ' ' || checked.failure INTO v_failure
  FROM pg_catalog.unnest(p_cohort_snapshot_ids) WITH ORDINALITY AS requested(id, ordinality)
  LEFT JOIN arena.leaderboard_snapshots AS cohort ON cohort.id = requested.id
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN cohort.id IS NULL THEN 'does not exist'
      WHEN cohort.source_id <> v_snapshot.source_id THEN 'belongs to another source'
      WHEN cohort.is_derived OR cohort.raw_object_id IS NULL THEN 'is itself a derived board'
      WHEN NOT cohort.count_check_passed THEN 'did not pass its count check'
      WHEN NOT (cohort.timeframe = ANY (v_source.timeframes_native))
        THEN 'is not a native timeframe of the source'
      WHEN cohort.scraped_at > v_snapshot.scraped_at THEN 'is newer than the derived board'
      WHEN cohort.scraped_at <= v_snapshot.scraped_at - c_cohort_max_age
        THEN 'is older than the 72 h native cohort bound'
    END AS failure
  ) AS checked
  WHERE checked.failure IS NOT NULL
  ORDER BY requested.ordinality
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'derived evidence cohort snapshot %', v_failure USING ERRCODE = '22023';
  END IF;
  v_native := ARRAY(
    SELECT DISTINCT timeframe.value
    FROM pg_catalog.unnest(v_source.timeframes_native) AS timeframe(value)
    WHERE timeframe.value IN (7, 30, 90)
    ORDER BY timeframe.value
  );
  IF ARRAY(
       SELECT cohort.timeframe::integer
       FROM arena.leaderboard_snapshots AS cohort
       WHERE cohort.id = ANY (v_cohort)
       ORDER BY cohort.timeframe
     ) IS DISTINCT FROM v_native THEN
    RAISE EXCEPTION 'derived evidence cohort is not exactly one board per native timeframe % of %',
      v_native, v_source.slug
      USING ERRCODE = '22023';
  END IF;

  -- Trust-bound under the existing native rule, not a copy of it.
  SELECT pg_catalog.string_agg(trust.snapshot_id::text, ',' ORDER BY trust.snapshot_id)
  INTO v_untrusted
  FROM public.rank_publication_trust_evidence(v_cohort) AS trust
  WHERE trust.trust_bound IS NOT TRUE;
  IF v_untrusted IS NOT NULL THEN
    RAISE EXCEPTION 'derived evidence cohort snapshot(s) % are not trust-bound', v_untrusted
      USING ERRCODE = '22023';
  END IF;

  -- The eligible cohort, as native-cohort.ts selects it.
  SELECT pg_catalog.count(DISTINCT member.trader_id)::integer INTO v_eligible
  FROM arena.leaderboard_entries AS member
  JOIN arena.leaderboard_snapshots AS cohort
    ON cohort.id = member.snapshot_id
   AND cohort.scraped_at = member.scraped_at
  WHERE cohort.id = ANY (v_cohort)
    AND member.rank <= v_source.deep_profile_topn;
  IF v_eligible = 0 THEN
    RAISE EXCEPTION 'derived evidence cohort has no eligible trader' USING ERRCODE = '22023';
  END IF;

  -- 5. The evidence covers exactly the board.
  SELECT pg_catalog.count(*)::integer INTO v_board_count
  FROM arena.leaderboard_entries AS board
  WHERE board.snapshot_id = p_snapshot_id
    AND board.scraped_at = v_snapshot.scraped_at;
  IF v_board_count <> v_snapshot.actual_count THEN
    RAISE EXCEPTION 'derived snapshot % holds % entries, its header counts %',
      p_snapshot_id, v_board_count, v_snapshot.actual_count
      USING ERRCODE = '22023';
  END IF;
  IF v_entry_count <> v_board_count THEN
    RAISE EXCEPTION 'derived evidence covers % of % entries of snapshot %',
      v_entry_count, v_board_count, p_snapshot_id
      USING ERRCODE = '22023';
  END IF;

  -- 6. Every entry: on the board, in the cohort, proven by a complete profile
  -- capture of the same source, trader and timeframe, fresh at board time.
  FOR v_row IN
    SELECT entry.trader_id,
           entry.profile_attempt_seq,
           entry.metrics,
           board.trader_id IS NOT NULL AS on_board,
           board.headline_roi,
           board.headline_pnl,
           board.headline_win_rate,
           EXISTS (
             SELECT 1
             FROM arena.leaderboard_entries AS member
             JOIN arena.leaderboard_snapshots AS cohort
               ON cohort.id = member.snapshot_id
              AND cohort.scraped_at = member.scraped_at
             WHERE cohort.id = ANY (v_cohort)
               AND member.trader_id = entry.trader_id
               AND member.rank <= v_source.deep_profile_topn
           ) AS in_cohort,
           outcome.attempt_seq IS NOT NULL AS has_outcome,
           outcome.terminal_state,
           outcome.attested_metrics,
           outcome.manifest,
           outcome.recorded_completed_at,
           attempt.source_id AS attempt_source_id,
           attempt.trader_id AS attempt_trader_id,
           attempt.timeframe AS attempt_timeframe,
           attempt.recorded_started_at
    FROM pg_catalog.jsonb_to_recordset(v_entries)
      AS entry(trader_id bigint, profile_attempt_seq bigint, metrics text[])
    LEFT JOIN arena.leaderboard_entries AS board
      ON board.snapshot_id = p_snapshot_id
     AND board.scraped_at = v_snapshot.scraped_at
     AND board.trader_id = entry.trader_id
    LEFT JOIN arena.profile_acquisition_outcomes AS outcome
      ON outcome.attempt_seq = entry.profile_attempt_seq
    LEFT JOIN arena.profile_acquisition_attempts AS attempt
      ON attempt.attempt_seq = outcome.attempt_seq
    ORDER BY entry.trader_id
  LOOP
    IF NOT v_row.on_board THEN
      RAISE EXCEPTION 'trader % is not on derived snapshot %', v_row.trader_id, p_snapshot_id
        USING ERRCODE = '22023';
    END IF;
    IF NOT v_row.in_cohort THEN
      RAISE EXCEPTION 'trader % is not in the native eligibility cohort of snapshot %',
        v_row.trader_id, p_snapshot_id
        USING ERRCODE = '22023';
    END IF;
    IF NOT v_row.has_outcome THEN
      RAISE EXCEPTION 'profile attempt % of trader % has no outcome',
        v_row.profile_attempt_seq, v_row.trader_id
        USING ERRCODE = '22023';
    END IF;
    IF v_row.terminal_state <> 'complete' THEN
      RAISE EXCEPTION 'profile attempt % of trader % is % not complete',
        v_row.profile_attempt_seq, v_row.trader_id, v_row.terminal_state
        USING ERRCODE = '22023';
    END IF;
    IF v_row.attempt_source_id <> v_snapshot.source_id THEN
      RAISE EXCEPTION 'profile attempt % is a capture of another source', v_row.profile_attempt_seq
        USING ERRCODE = '22023';
    END IF;
    IF v_row.attempt_trader_id <> v_row.trader_id THEN
      RAISE EXCEPTION 'profile attempt % is a capture of trader %, not %',
        v_row.profile_attempt_seq, v_row.attempt_trader_id, v_row.trader_id
        USING ERRCODE = '22023';
    END IF;
    IF v_row.attempt_timeframe <> v_snapshot.timeframe THEN
      RAISE EXCEPTION 'profile attempt % is a capture of timeframe %, not %',
        v_row.profile_attempt_seq, v_row.attempt_timeframe, v_snapshot.timeframe
        USING ERRCODE = '22023';
    END IF;
    IF v_row.recorded_completed_at > v_snapshot.scraped_at THEN
      RAISE EXCEPTION 'profile attempt % finished after derived snapshot %',
        v_row.profile_attempt_seq, p_snapshot_id
        USING ERRCODE = '22023';
    END IF;
    IF v_row.recorded_started_at
         <= v_snapshot.scraped_at - v_max_age_hours * interval '1 hour' THEN
      RAISE EXCEPTION 'profile attempt % is older than the % h derived max age of snapshot %',
        v_row.profile_attempt_seq, v_max_age_hours, p_snapshot_id
        USING ERRCODE = '22023';
    END IF;

    -- The entry attests exactly its non-NULL headline metrics (an unproven
    -- headline value must be NULL), including the sort metric.
    v_expected_metrics := ARRAY(
      SELECT headline.name
      FROM (VALUES
        ('pnl', v_row.headline_pnl),
        ('roi', v_row.headline_roi),
        ('win_rate', v_row.headline_win_rate)
      ) AS headline(name, value)
      WHERE headline.value IS NOT NULL
      ORDER BY headline.name
    );
    IF v_row.metrics IS DISTINCT FROM v_expected_metrics THEN
      RAISE EXCEPTION 'trader % evidence metrics % are not its non-NULL headline metrics %',
        v_row.trader_id, v_row.metrics, v_expected_metrics
        USING ERRCODE = '22023';
    END IF;
    IF NOT (v_sort = ANY (v_row.metrics)) THEN
      RAISE EXCEPTION 'trader % has no proven % (the sort metric)', v_row.trader_id, v_sort
        USING ERRCODE = '22023';
    END IF;
    FOREACH v_metric IN ARRAY v_row.metrics LOOP
      IF NOT (v_metric = ANY (v_row.attested_metrics)) THEN
        RAISE EXCEPTION 'profile attempt % did not attest % for trader %',
          v_row.profile_attempt_seq, v_metric, v_row.trader_id
          USING ERRCODE = '22023';
      END IF;
      v_headline := CASE v_metric
        WHEN 'roi' THEN v_row.headline_roi
        WHEN 'pnl' THEN v_row.headline_pnl
        ELSE v_row.headline_win_rate
      END;
      v_manifest_value := v_row.manifest->'metrics'->v_metric->'value';
      IF pg_catalog.jsonb_typeof(v_manifest_value) IS DISTINCT FROM 'number'
         OR (v_manifest_value #>> '{}')::numeric <> v_headline THEN
        RAISE EXCEPTION 'trader % headline % % is not the value % profile attempt % captured',
          v_row.trader_id, v_metric, v_headline, v_manifest_value, v_row.profile_attempt_seq
          USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END LOOP;

  -- 7. The board is ranked by its sort metric (derive-boards.ts ORDER BY DESC).
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT ranked.value,
             pg_catalog.lag(ranked.value) OVER (ORDER BY ranked.rank, ranked.trader_id) AS previous
      FROM (
        SELECT board.rank,
               board.trader_id,
               CASE v_sort
                 WHEN 'roi' THEN board.headline_roi
                 WHEN 'pnl' THEN board.headline_pnl
                 ELSE board.headline_win_rate
               END AS value
        FROM arena.leaderboard_entries AS board
        WHERE board.snapshot_id = p_snapshot_id
          AND board.scraped_at = v_snapshot.scraped_at
      ) AS ranked
    ) AS ordered
    WHERE ordered.previous < ordered.value
  ) THEN
    RAISE EXCEPTION 'derived snapshot % is not ranked by %', p_snapshot_id, v_sort
      USING ERRCODE = '22023';
  END IF;

  -- 8. Record.
  PERFORM pg_catalog.set_config(
    'arena.derived_leaderboard_evidence_mutation_path', 'record_derived_leaderboard_evidence', true
  );
  INSERT INTO arena.derived_leaderboard_evidence (
    snapshot_id, contract, cohort_snapshot_ids, sort_metric, eligible_count
  ) VALUES (
    p_snapshot_id, p_contract, v_cohort, p_sort_metric, v_eligible
  );
  INSERT INTO arena.derived_leaderboard_entry_evidence (
    snapshot_id, trader_id, profile_attempt_seq, metrics
  )
  SELECT p_snapshot_id, entry.trader_id, entry.profile_attempt_seq, entry.metrics
  FROM pg_catalog.jsonb_to_recordset(v_entries)
    AS entry(trader_id bigint, profile_attempt_seq bigint, metrics text[]);
  PERFORM pg_catalog.set_config('arena.derived_leaderboard_evidence_mutation_path', '', true);

  recorded_snapshot_id := p_snapshot_id;
  recorded_eligible_count := v_eligible;
  recorded_entry_count := v_entry_count;
  replayed := false;
  RETURN NEXT;
END
$function$;

ALTER TABLE arena.derived_leaderboard_evidence OWNER TO postgres;
ALTER TABLE arena.derived_leaderboard_entry_evidence OWNER TO postgres;
ALTER TABLE arena.derived_leaderboard_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE arena.derived_leaderboard_entry_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE
  arena.derived_leaderboard_evidence,
  arena.derived_leaderboard_entry_evidence
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation() OWNER TO postgres;
ALTER FUNCTION arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.reject_direct_derived_leaderboard_evidence_mutation()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- The worker calls the RPC; nothing writes the evidence directly.
GRANT SELECT ON TABLE arena.derived_leaderboard_evidence TO service_role;
GRANT SELECT ON TABLE arena.derived_leaderboard_entry_evidence TO service_role;
GRANT EXECUTE ON FUNCTION arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb)
  TO service_role;

DO $postflight$
DECLARE
  v_function oid := pg_catalog.to_regprocedure(
    'arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)'
  );
  v_row pg_catalog.pg_proc%ROWTYPE;
BEGIN
  SELECT function_row.* INTO STRICT v_row
  FROM pg_catalog.pg_proc AS function_row
  WHERE function_row.oid = v_function;
  IF NOT v_row.prosecdef
     OR v_row.proowner <> 'postgres'::pg_catalog.regrole
     OR v_row.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, pg_temp']::text[]
     OR pg_catalog.has_function_privilege('anon', v_function, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_function, 'EXECUTE')
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.aclexplode(v_row.proacl) AS acl_row
       WHERE acl_row.privilege_type = 'EXECUTE'
         AND acl_row.grantee NOT IN (v_row.proowner, 'service_role'::pg_catalog.regrole)
     ) THEN
    RAISE EXCEPTION 'record_derived_leaderboard_evidence did not take the reviewed definer shape';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_class AS table_row
    WHERE table_row.oid IN (
        'arena.derived_leaderboard_evidence'::pg_catalog.regclass,
        'arena.derived_leaderboard_entry_evidence'::pg_catalog.regclass
      )
      AND table_row.relowner = 'postgres'::pg_catalog.regrole
      AND table_row.relrowsecurity
  ) <> 2
     OR pg_catalog.has_table_privilege('anon', 'arena.derived_leaderboard_evidence', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'arena.derived_leaderboard_evidence', 'SELECT')
     OR pg_catalog.has_table_privilege('anon', 'arena.derived_leaderboard_entry_evidence', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'arena.derived_leaderboard_entry_evidence', 'SELECT')
     OR pg_catalog.has_table_privilege(
          'service_role', 'arena.derived_leaderboard_evidence', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR pg_catalog.has_table_privilege(
          'service_role', 'arena.derived_leaderboard_entry_evidence', 'INSERT,UPDATE,DELETE,TRUNCATE')
     OR NOT pg_catalog.has_table_privilege('service_role', 'arena.derived_leaderboard_evidence', 'SELECT')
     OR NOT pg_catalog.has_table_privilege(
          'service_role', 'arena.derived_leaderboard_entry_evidence', 'SELECT') THEN
    RAISE EXCEPTION 'derived leaderboard evidence tables did not take the reviewed owner / RLS / grant shape';
  END IF;

  -- Four append-only triggers, all on the two new tables.
  IF (
    SELECT pg_catalog.count(*)
    FROM pg_catalog.pg_trigger AS trigger_row
    WHERE trigger_row.tgfoid = pg_catalog.to_regprocedure(
            'arena.reject_direct_derived_leaderboard_evidence_mutation()'
          )
      AND trigger_row.tgenabled = 'O'
      AND NOT trigger_row.tgisinternal
      AND trigger_row.tgrelid IN (
        'arena.derived_leaderboard_evidence'::pg_catalog.regclass,
        'arena.derived_leaderboard_entry_evidence'::pg_catalog.regclass
      )
  ) <> 4
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.pg_trigger AS trigger_row
       WHERE trigger_row.tgfoid = pg_catalog.to_regprocedure(
               'arena.reject_direct_derived_leaderboard_evidence_mutation()'
             )
         AND trigger_row.tgrelid NOT IN (
           'arena.derived_leaderboard_evidence'::pg_catalog.regclass,
           'arena.derived_leaderboard_entry_evidence'::pg_catalog.regclass
         )
     ) THEN
    RAISE EXCEPTION 'derived leaderboard evidence append-only triggers are not exact';
  END IF;

  -- Foreign keys: exactly header, traders and profile outcomes; nothing
  -- points at arena.leaderboard_snapshots.
  IF ARRAY(
       SELECT constraint_row.conrelid::pg_catalog.regclass::text || '->'
              || constraint_row.confrelid::pg_catalog.regclass::text || ':'
              || constraint_row.confdeltype::text
       FROM pg_catalog.pg_constraint AS constraint_row
       WHERE constraint_row.contype = 'f'
         AND constraint_row.conrelid IN (
           'arena.derived_leaderboard_evidence'::pg_catalog.regclass,
           'arena.derived_leaderboard_entry_evidence'::pg_catalog.regclass
         )
       ORDER BY 1
     ) IS DISTINCT FROM ARRAY[
       'arena.derived_leaderboard_entry_evidence->arena.derived_leaderboard_evidence:r',
       'arena.derived_leaderboard_entry_evidence->arena.profile_acquisition_outcomes:r',
       'arena.derived_leaderboard_entry_evidence->arena.traders:r'
     ]::text[] THEN
    RAISE EXCEPTION 'derived leaderboard evidence foreign keys are not the reviewed shape';
  END IF;
END
$postflight$;

NOTIFY pgrst, 'reload schema';

COMMIT;
