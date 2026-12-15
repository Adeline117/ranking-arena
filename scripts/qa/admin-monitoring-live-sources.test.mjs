/**
 * D-06 (#1224, Refs #955): admin monitoring shows only live, worker-side data.
 *
 * `pipeline_logs` is written only by PipelineLogger inside the cron wrappers
 * (lib/api/with-cron.ts, lib/cron/with-cron-budget.ts), which return 410 under
 * the V1 cron hold before logging. `cron_logs` is written only by
 * `logCronExecution` (lib/cron/utils.ts), which has no caller. The ingest
 * worker writes neither. Any monitoring surface reading them shows numbers
 * frozen at the moment cron stopped, which look healthy.
 *
 * `pipeline_metrics` (#1285) is the same story: its only writers were the
 * `recordFetch*` helpers in lib/utils/pipeline-monitor.ts, which had no caller,
 * and the worker never wrote it; its sole reader was /api/admin/pipeline.
 *
 * This guard keeps admin and health monitoring code off those tables. Each
 * remaining reference must be listed in ALLOWED with the reason it does not
 * present frozen data as pipeline status.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const SCAN_ROOTS = ['app/(app)/admin', 'app/api/admin', 'app/api/health']
const SCAN_FILES = ['lib/services/platform-health.ts']
const CODE = /\.(?:ts|tsx|mjs|js)$/
const SKIP_DIRS = new Set(['__tests__', 'node_modules'])

const FROZEN_READ = [
  /\.from\(\s*['"`](?:pipeline_logs|cron_logs|pipeline_metrics)['"`]\s*\)/,
  /\bPipelineLogger\b/,
  /['"]@\/lib\/services\/pipeline-logger['"]/,
  /\blogCronExecution\b/,
  /['"]@\/lib\/utils\/pipeline-monitor['"]/,
]

const ALLOWED = new Map([
  [
    'app/api/health/supabase-pool/route.ts',
    // Fallback DB reachability probe when get_active_connections() is missing:
    // selects one id and discards it. It reports `db_reachable`, never job
    // status, so a frozen table still proves the pool answers.
    'reachability probe only (select id limit 1), no pipeline status derived',
  ],
])

const RETIRED_FROZEN_READERS = [
  'app/api/admin/metrics/trends/route.ts',
  'app/(app)/admin/monitoring/components/MetricsTrends.tsx',
  'app/api/admin/monitoring/enrichment-completeness/route.ts',
  'app/(app)/admin/monitoring/components/EnrichmentCompleteness.tsx',
  'app/api/admin/observability/route.ts',
  'app/api/platforms/health/route.ts',
  // #1285: pipeline_metrics reader and its no-caller writer module.
  'app/api/admin/pipeline/route.ts',
  'lib/utils/pipeline-monitor.ts',
]

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (CODE.test(name) && !/\.test\.[a-z]+$/.test(name)) out.push(full)
  }
  return out
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
}

function monitoringFiles() {
  const files = []
  for (const root of SCAN_ROOTS) walk(resolve(ROOT, root), files)
  for (const file of SCAN_FILES) files.push(resolve(ROOT, file))
  return files.map((file) => relative(ROOT, file))
}

test('admin and health monitoring code reads no frozen cron-wrapper log or pipeline_metrics', () => {
  const files = monitoringFiles()
  assert.ok(files.length > 20, `expected to scan the monitoring tree, got ${files.length}`)

  const offenders = []
  const allowedHits = new Set()
  for (const file of files) {
    const code = stripComments(readFileSync(resolve(ROOT, file), 'utf8'))
    if (!FROZEN_READ.some((pattern) => pattern.test(code))) continue
    if (ALLOWED.has(file)) allowedHits.add(file)
    else offenders.push(file)
  }

  assert.deepEqual(
    offenders,
    [],
    'monitoring must use worker-side sources (arena_pipeline_panel, get_platform_freshness, ...)'
  )
  // Keep the allowlist tight: an entry that no longer matches must be removed.
  assert.deepEqual([...allowedHits].sort(), [...ALLOWED.keys()].sort())
})

test('the frozen readers removed by D-06 stay deleted', () => {
  for (const file of RETIRED_FROZEN_READERS) {
    assert.equal(existsSync(resolve(ROOT, file)), false, `${file} must stay deleted`)
  }
})

test('the admin monitoring page keeps its live worker-side panels', () => {
  const page = readFileSync(resolve(ROOT, 'app/(app)/admin/monitoring/page.tsx'), 'utf8')
  for (const panel of ['ArenaPipelinePanel', 'BackfillPanel', 'TrustScorecardPanel']) {
    assert.match(page, new RegExp(`<${panel}\\b`))
  }
  for (const [route, rpc] of [
    ['app/api/admin/monitoring/arena-pipeline/route.ts', 'arena_pipeline_panel'],
    ['app/api/admin/monitoring/backfill/route.ts', 'arena_backfill_panel'],
    ['app/api/admin/monitoring/trust-scorecard/route.ts', 'arena_trust_scorecard'],
    ['app/api/health/pipeline/route.ts', 'get_platform_freshness'],
  ]) {
    assert.match(readFileSync(resolve(ROOT, route), 'utf8'), new RegExp(`rpc\\('${rpc}'\\)`))
  }
})
