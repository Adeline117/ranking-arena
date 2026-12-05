-- #947: arena.scan_raw_storage_orphans timed out (57014) on the first page of
-- every run since 2026-12-03, so no orphan pass ever completed and, before
-- #942, it also blocked RAW pointer GC.
--
-- Cause: every storage.objects index on name is declared COLLATE "C"
-- (idx_objects_bucket_id_name and friends), while the database default is
-- en_US.UTF-8. The page query compared and ordered by the default collation,
-- so the planner could not use the index and ran a parallel seq scan plus a
-- sort over the whole bucket (~9M objects) for each 5,000-object page.
-- Production EXPLAIN (no ANALYZE): cost 1.22M seq scan + sort before,
-- Index Only Scan using idx_objects_bucket_id_name cost ~1.6K after.
--
-- Fix: the page comparison, ORDER BY and the cursor max() use COLLATE "C".
-- Nothing else in the function changes. The stored cursor
-- (raw_retention_settings.orphan_scan_after) has never advanced past '', so
-- switching the walk order cannot skip or repeat objects mid-pass; even a
-- non-empty cursor would only make one pass revisit or miss names that sort
-- differently, and missed orphans are found on the next pass.
--
-- CREATE OR REPLACE keeps owner, grants and the SECURITY DEFINER settings
-- that 20261118134316 established; they are re-asserted below anyway.

BEGIN;

CREATE OR REPLACE FUNCTION arena.scan_raw_storage_orphans(
  p_page_size integer DEFAULT 50000,
  p_retention_days integer DEFAULT 30,
  p_enqueue boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '5s'
AS $function$
DECLARE
  c_backlog_cap constant bigint := 200000;
  v_settings arena.raw_retention_settings%ROWTYPE;
  v_cutoff timestamptz;
  v_objects bigint;
  v_bytes bigint;
  v_orphans bigint;
  v_orphan_bytes bigint;
  v_last_name text;
  v_enqueued bigint := 0;
  v_backlog bigint;
  v_pass_complete boolean;
  v_completed jsonb;
BEGIN
  PERFORM arena.raw_retention_require_statement_timeout();
  IF p_page_size IS NULL OR p_page_size < 1 OR p_page_size > 200000 THEN
    RAISE EXCEPTION 'orphan scan page must be between 1 and 200000 objects'
      USING ERRCODE = '22023';
  END IF;
  IF p_retention_days IS NULL OR p_retention_days < 30 OR p_retention_days > 3650 THEN
    RAISE EXCEPTION 'RAW retention window must be between 30 and 3650 days'
      USING ERRCODE = '22023';
  END IF;
  IF p_enqueue IS NULL THEN
    RAISE EXCEPTION 'orphan scan mode must be explicit' USING ERRCODE = '22023';
  END IF;
  v_cutoff := pg_catalog.statement_timestamp() - pg_catalog.make_interval(days => p_retention_days);

  SELECT settings.* INTO STRICT v_settings
    FROM arena.raw_retention_settings AS settings
   WHERE settings.singleton
   FOR UPDATE;

  IF p_enqueue THEN
    IF NOT v_settings.delete_enabled THEN
      RAISE EXCEPTION 'RAW retention delete switch is off' USING ERRCODE = '55000';
    END IF;
    SELECT pg_catalog.count(*) INTO v_backlog
      FROM (SELECT 1 FROM arena.raw_orphan_gc_queue LIMIT c_backlog_cap) AS capped;
    IF v_backlog + p_page_size > c_backlog_cap THEN
      RETURN pg_catalog.jsonb_build_object(
        'contract', 'arena.raw-storage-orphan-scan@1',
        'mode', 'enqueue',
        'skipped', 'orphan_backlog_cap',
        'orphan_queue_rows', v_backlog,
        'cursor', v_settings.orphan_scan_after
      );
    END IF;
  END IF;

  WITH page AS MATERIALIZED (
    SELECT object_row.name,
           object_row.created_at,
           CASE WHEN object_row.metadata->>'size' ~ '^[0-9]{1,18}$'
                THEN (object_row.metadata->>'size')::bigint END AS bytes
      FROM storage.objects AS object_row
     WHERE object_row.bucket_id = 'raw-snapshots'
       AND object_row.name COLLATE "C" > v_settings.orphan_scan_after COLLATE "C"
     ORDER BY object_row.name COLLATE "C"
     LIMIT p_page_size
  ),
  orphan AS MATERIALIZED (
    SELECT page.name, page.created_at, page.bytes
      FROM page
     WHERE page.created_at < v_cutoff
       AND NOT EXISTS (
         SELECT 1 FROM arena.raw_objects AS raw WHERE raw.storage_path = page.name
       )
       AND NOT EXISTS (
         SELECT 1 FROM arena.raw_object_gc_queue AS gc WHERE gc.storage_path = page.name
       )
  ),
  queued AS (
    INSERT INTO arena.raw_orphan_gc_queue (storage_path, object_created_at, object_bytes)
    SELECT orphan.name, orphan.created_at, orphan.bytes
      FROM orphan
     WHERE p_enqueue
    ON CONFLICT (storage_path) DO NOTHING
    RETURNING 1
  )
  SELECT (SELECT pg_catalog.count(*) FROM page),
         (SELECT COALESCE(pg_catalog.sum(page.bytes), 0) FROM page),
         (SELECT pg_catalog.count(*) FROM orphan),
         (SELECT COALESCE(pg_catalog.sum(orphan.bytes), 0) FROM orphan),
         (SELECT pg_catalog.max(page.name COLLATE "C") FROM page),
         (SELECT pg_catalog.count(*) FROM queued)
    INTO v_objects, v_bytes, v_orphans, v_orphan_bytes, v_last_name, v_enqueued;

  v_pass_complete := v_objects < p_page_size;

  UPDATE arena.raw_retention_settings AS settings
     SET orphan_pass_started_at = COALESCE(settings.orphan_pass_started_at, pg_catalog.statement_timestamp()),
         orphan_pass_objects = settings.orphan_pass_objects + v_objects,
         orphan_pass_bytes = settings.orphan_pass_bytes + v_bytes,
         orphan_pass_orphans = settings.orphan_pass_orphans + v_orphans,
         orphan_pass_orphan_bytes = settings.orphan_pass_orphan_bytes + v_orphan_bytes,
         orphan_scan_after = COALESCE(v_last_name, settings.orphan_scan_after),
         updated_at = pg_catalog.statement_timestamp()
   WHERE settings.singleton
  RETURNING pg_catalog.jsonb_build_object(
    'started_at', settings.orphan_pass_started_at,
    'completed_at', pg_catalog.statement_timestamp(),
    'retention_days', p_retention_days,
    'objects', settings.orphan_pass_objects,
    'bytes', settings.orphan_pass_bytes,
    'orphans', settings.orphan_pass_orphans,
    'orphan_bytes', settings.orphan_pass_orphan_bytes
  )
  INTO v_completed;

  IF v_pass_complete THEN
    UPDATE arena.raw_retention_settings AS settings
       SET last_completed_orphan_pass = v_completed,
           orphan_scan_after = '',
           orphan_pass_started_at = NULL,
           orphan_pass_objects = 0,
           orphan_pass_bytes = 0,
           orphan_pass_orphans = 0,
           orphan_pass_orphan_bytes = 0,
           updated_at = pg_catalog.statement_timestamp()
     WHERE settings.singleton;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'arena.raw-storage-orphan-scan@1',
    'mode', CASE WHEN p_enqueue THEN 'enqueue' ELSE 'count' END,
    'retention_days', p_retention_days,
    'page_objects', v_objects,
    'page_bytes', v_bytes,
    'page_orphans', v_orphans,
    'page_orphan_bytes', v_orphan_bytes,
    'enqueued', v_enqueued,
    'pass_complete', v_pass_complete,
    'pass', v_completed
  );
END;
$function$;

ALTER FUNCTION arena.scan_raw_storage_orphans(integer, integer, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION arena.scan_raw_storage_orphans(integer, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION arena.scan_raw_storage_orphans(integer, integer, boolean) TO service_role;

COMMIT;
