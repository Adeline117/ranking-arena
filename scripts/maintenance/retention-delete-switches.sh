#!/usr/bin/env bash
#
# Owner-only switches for the two count-first retention paths
# (docs/data-plan-2026-11-30/04-storage-reclaim-runbook.md §3):
#
#   trust  arena.trust_evidence_retention_settings.delete_enabled
#          (+ worker env INGEST_TRUST_EVIDENCE_RETENTION_DELETE=1)
#   raw    arena.raw_retention_settings.delete_enabled
#          (+ worker env INGEST_RAW_RETENTION_DELETE=1)
#
# Each path deletes only when BOTH keys are on; the worker log reports the
# missing ones as delete_blocked_by: ["env", "db_switch"]. This script turns the
# database key; the worker env key is a worker deployment (separate owner step).
#
# Usage (DATABASE_URL = owner `postgres` role, session port 5432):
#   retention-delete-switches.sh status                         # read-only (default)
#   retention-delete-switches.sh enable trust --backup-ref <id> # db key on
#   retention-delete-switches.sh enable raw   --backup-ref <id>
#   retention-delete-switches.sh disable trust|raw|all          # db key off (any time)
#   retention-delete-switches.sh drain-trust [--max-minutes 30] [--row-cap 100000]
#
# `enable` and `drain-trust` refuse to run inside the scoring window (even UTC
# hours :00-:14, odd hours :55-:59). `disable` is the kill switch and always
# runs. `drain-trust` calls the same bounded function the worker calls
# (arena.retain_trust_evidence, one transaction per batch, 3 min
# statement_timeout, 5 s lock_timeout) until nothing is left or the budget
# ends; Ctrl-C between batches is safe (each batch commits or rolls back whole).
#
# Never prints the connection string. Requires psql 17.

set -Eeuo pipefail

PSQL="${PSQL:-psql}"
: "${DATABASE_URL:?DATABASE_URL is required (owner role, session connection on port 5432)}"

psql_ro() {
  PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=30s -c lock_timeout=5s' \
    "$PSQL" "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atq -F ' | ' "$@"
}
psql_rw() {
  PGOPTIONS='-c statement_timeout=30s -c lock_timeout=5s' \
    "$PSQL" "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atq -F ' | ' "$@"
}

in_scoring_window() {
  # Fixture override: only honoured against a local socket (host=/...).
  if [[ "${RETENTION_SWITCHES_FIXTURE_ANY_TIME:-}" == 1 && "$DATABASE_URL" == *"host=/"* ]]; then
    return 1
  fi
  local hour minute
  hour=$((10#$(date -u +%H)))
  minute=$((10#$(date -u +%M)))
  if ((hour % 2 == 0)); then ((minute < 15)); else ((minute >= 55)); fi
}

refuse_in_scoring_window() {
  if in_scoring_window; then
    echo "refusing: inside the scoring window (even UTC hours :00-:14, odd hours :55-:59)" >&2
    exit 3
  fi
}

settings_table() {
  case "$1" in
    trust) echo "arena.trust_evidence_retention_settings" ;;
    raw) echo "arena.raw_retention_settings" ;;
    *) echo "unknown path '$1' (trust|raw)" >&2; exit 2 ;;
  esac
}

status() {
  echo "== database switches"
  psql_ro -c "SELECT 'trust', delete_enabled, updated_at FROM arena.trust_evidence_retention_settings WHERE singleton
              UNION ALL
              SELECT 'raw', delete_enabled, updated_at FROM arena.raw_retention_settings WHERE singleton"
  echo "== trust evidence: eligible snapshots (count mode, nothing deleted)"
  psql_ro -c "SELECT pg_catalog.jsonb_pretty(result - 'would_delete')
                FROM (SELECT arena.retain_trust_evidence(false, 1000) AS result) AS call"
  echo "== trust evidence: purge audit"
  psql_ro -c "SELECT state, disposition, pg_catalog.count(*), pg_catalog.sum(deleted_entries),
                     pg_catalog.sum(deleted_observations), pg_catalog.sum(deleted_artifacts)
                FROM arena.trust_evidence_retention_purges GROUP BY 1, 2 ORDER BY 1, 2"
  echo "== raw: last completed pointer pass / pass in progress / queues"
  psql_ro -c "SELECT pg_catalog.jsonb_pretty(last_completed_pointer_pass) FROM arena.raw_retention_settings WHERE singleton"
  psql_ro -c "SELECT pointer_pass_started_at, pointer_pass_rows, pointer_pass_eligible_rows,
                     pg_catalog.pg_size_pretty(pointer_pass_eligible_bytes::bigint)
                FROM arena.raw_retention_settings WHERE singleton"
  psql_ro -c "SELECT 'raw_object_gc_queue', pg_catalog.count(*) FROM arena.raw_object_gc_queue
              UNION ALL SELECT 'raw_orphan_gc_queue', pg_catalog.count(*) FROM arena.raw_orphan_gc_queue"
  echo "== sizes (planner estimates)"
  psql_ro -c "SELECT relation::text, pg_catalog.pg_size_pretty(pg_catalog.pg_total_relation_size(relation)),
                     (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = relation)
                FROM pg_catalog.unnest(ARRAY[
                  'arena.metric_trust_observations', 'arena.metric_trust_artifacts',
                  'arena.metric_trust_runs', 'arena.raw_objects', 'arena.leaderboard_snapshots'
                ]::pg_catalog.regclass[]) AS relation"
}

set_switch() {
  local path="$1" value="$2" table
  table="$(settings_table "$path")"
  psql_rw -c "UPDATE $table SET delete_enabled = $value, updated_at = pg_catalog.statement_timestamp()
               WHERE singleton RETURNING '$path', delete_enabled, updated_at"
}

enable() {
  local path="${1:-}" backup_ref=""
  shift || true
  while (($#)); do
    case "$1" in
      --backup-ref) backup_ref="${2:-}"; shift 2 ;;
      *) echo "unknown option $1" >&2; exit 2 ;;
    esac
  done
  settings_table "$path" >/dev/null
  if [[ -z "$backup_ref" ]]; then
    echo "refusing: --backup-ref <id> is required (the backup taken before turning deletes on)" >&2
    exit 2
  fi
  refuse_in_scoring_window
  echo "enabling $path deletes (backup reference: $backup_ref)"
  set_switch "$path" true
  if [[ "$path" == trust ]]; then
    echo "next: the worker deletes only with INGEST_TRUST_EVIDENCE_RETENTION_DELETE=1 in its env (worker deployment step)."
  else
    echo "next: the worker deletes only with INGEST_RAW_RETENTION_DELETE=1 in its env (worker deployment step)."
  fi
}

disable() {
  case "${1:-}" in
    trust | raw) set_switch "$1" false ;;
    all) set_switch trust false; set_switch raw false ;;
    *) echo "usage: disable trust|raw|all" >&2; exit 2 ;;
  esac
}

drain_trust() {
  local max_minutes=30 row_cap=100000
  while (($#)); do
    case "$1" in
      --max-minutes) max_minutes="${2:?}"; shift 2 ;;
      --row-cap) row_cap="${2:?}"; shift 2 ;;
      *) echo "unknown option $1" >&2; exit 2 ;;
    esac
  done
  [[ "$max_minutes" =~ ^[0-9]+$ && "$row_cap" =~ ^[0-9]+$ ]] || { echo "numeric options only" >&2; exit 2; }
  ((row_cap >= 1000 && row_cap <= 200000)) || { echo "--row-cap must be 1000..200000" >&2; exit 2; }
  if [[ "$(psql_ro -c "SELECT delete_enabled FROM arena.trust_evidence_retention_settings WHERE singleton")" != t ]]; then
    echo "refusing: the trust database key is off (enable trust first)" >&2
    exit 3
  fi
  local deadline=$(($(date +%s) + max_minutes * 60)) stop=0 result rows
  trap 'stop=1; echo "stop requested; finishing the batch in flight" >&2' INT TERM
  while ((stop == 0)) && (($(date +%s) < deadline)); do
    if in_scoring_window; then
      echo "scoring window: waiting 60 s"
      sleep 60
      continue
    fi
    # One batch = one transaction; the function refuses unless the db key is on
    # and statement_timeout <= 3 min. A timed-out batch rolls back whole.
    if ! result="$(PGOPTIONS='-c lock_timeout=5s' "$PSQL" "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atq <<SQL
BEGIN;
SET LOCAL statement_timeout = '180s';
SET LOCAL lock_timeout = '5s';
SELECT (arena.retain_trust_evidence(true, $row_cap))->'deleted';
COMMIT;
SQL
)"; then
      if ((row_cap > 1000)); then row_cap=$((row_cap / 2)); ((row_cap < 1000)) && row_cap=1000; fi
      echo "batch failed and rolled back; next row cap $row_cap" >&2
      sleep 10
      continue
    fi
    rows="$(printf '%s' "$result" | sed -n 's/.*"rows": *\([0-9]*\).*/\1/p' | tail -1)"
    echo "$(date -u +%FT%TZ) $result"
    [[ "$rows" == 0 ]] && { echo "nothing left in scope"; break; }
    sleep 5
  done
}

command="${1:-status}"
shift || true
case "$command" in
  status) status ;;
  enable) enable "$@" ;;
  disable) disable "$@" ;;
  drain-trust) refuse_in_scoring_window; drain_trust "$@" ;;
  *) echo "usage: status | enable trust|raw --backup-ref <id> | disable trust|raw|all | drain-trust [--max-minutes N] [--row-cap N]" >&2; exit 2 ;;
esac
