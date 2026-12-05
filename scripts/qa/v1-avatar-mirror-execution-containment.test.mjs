// Avatar mirror execution boundary (#951). The mirror was a source-only no-op
// from 2026-08-17 (d5f309019) until #951 brought it back as a bounded job.
// These checks pin the bounds: opt-in flag, published boards only, exact-host
// allowlist through the SSRF-safe fetch, and a singleton hourly schedule. The
// public avatar proxy stays a 410 tombstone
// (v1-avatar-proxy-acquisition-containment.test.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function readSource(relativePath) {
  return readFileSync(resolve(ROOT, relativePath), 'utf8')
}

const processor = readSource('worker/src/ingest/processors/avatar-mirror.ts')
const policy = readSource('lib/ingest/avatar-mirror-policy.ts')
const maintenanceSchedules = readSource('worker/src/ingest/maintenance-standby.ts')
const scheduler = readSource('worker/src/ingest/scheduler.ts')
const sourceJobRouting = readSource('worker/src/ingest/source-job-routing.ts')
const jobNames = readSource('worker/src/ingest/job-names.ts')
const ingestWorker = readSource('worker/src/ingest-worker.ts')
const proxyPublication = readSource('lib/security/v1-avatar-proxy-publication.ts')

test('avatar-mirror does nothing unless AVATAR_MIRROR_ENABLED=1', () => {
  const entryStart = processor.indexOf('export async function processAvatarMirror(')
  assert.ok(entryStart >= 0)
  const entry = processor.slice(entryStart)
  const flag = entry.indexOf("process.env.AVATAR_MIRROR_ENABLED !== '1'")
  assert.ok(flag >= 0)
  for (const sideEffect of ['getIngestPool(', 'buildUpload(', 'runAvatarMirror(']) {
    const position = entry.indexOf(sideEffect)
    assert.ok(position > flag, `${sideEffect} must come after the opt-in flag`)
  }
  assert.match(entry.slice(flag, entry.indexOf('getIngestPool(')), /skipped:\s*'disabled'/)
})

test('avatar-mirror downloads only through the SSRF-safe fetch and the exact-host allowlist', () => {
  // The only direct fetch() is the Storage client's upload timeout wrapper.
  assert.equal(processor.match(/\bfetch\s*\(/g)?.length, 1)
  assert.match(processor, /fetch\(input, \{ \.\.\.init, signal: AbortSignal\.timeout\(/)
  assert.match(processor, /safeFetch\(url\.href,\s*\{\s*isAllowed: isAllowedAvatarMirrorUrl,/)
  assert.match(processor, /readBodyCapped\(response, AVATAR_MIRROR_MAX_BYTES\)/)
  assert.match(processor, /validateAvatarContent\(contentType, bytes\)/)

  assert.match(policy, /url\.protocol !== 'https:'/)
  assert.match(policy, /AVATAR_MIRROR_ALLOWED_HOSTS\.has\(url\.hostname\.toLowerCase\(\)\)/)
  // Exact hostnames only: no suffix/substring host matching in the policy.
  assert.doesNotMatch(policy, /hostname[^\n]*\.(endsWith|includes|startsWith)\(/)
  assert.match(policy, /sniffImage\(bytes\)/)
  for (const marker of [
    'avatar-default',
    'default-avatar',
    'square-default-avatar',
    '/avatar_default/',
    'deadpool/image-',
    'masert_avatar_',
  ]) {
    assert.ok(policy.includes(`'${marker}'`), `default-avatar marker ${marker}`)
  }
})

test('avatar-mirror reads only the public boards, bounded, and never re-mirrors', () => {
  const sqlStart = processor.indexOf('export const AVATAR_MIRROR_CANDIDATES_SQL = `')
  const sqlEnd = processor.indexOf('`', sqlStart + 50)
  const sql = processor.slice(sqlStart, sqlEnd)
  assert.equal(sql.match(/FROM public\.public_ranked_leaderboard/g)?.length, 3)
  assert.equal(sql.match(/ORDER BY rank LIMIT \$1/g)?.length, 3)
  assert.match(sql, /t\.avatar_url_mirror IS NULL/)
  assert.match(sql, /avatar_mirror_failed_at/)

  assert.match(processor, /AVATAR_MIRROR_MAX_BATCH = 500\b/)
  assert.match(processor, /AVATAR_MIRROR_MAX_RANK_DEPTH = 5000\b/)
  assert.match(processor, /AVATAR_MIRROR_DEADLINE_MS = 10 \* 60_000\b/)
  assert.match(processor, /SET LOCAL statement_timeout = \$\{AVATAR_MIRROR_SELECT_TIMEOUT_MS\}/)
  assert.match(processor, /await deps\.sleep\(AVATAR_MIRROR_PACING_MS\)/)
  // Every write is a single-row UPDATE of an unmirrored trader.
  assert.equal(processor.match(/UPDATE arena\.traders/g)?.length, 2)
  assert.equal(processor.match(/WHERE id = \$1\s+AND avatar_url_mirror IS NULL/g)?.length, 2)
  assert.doesNotMatch(processor, /\b(INSERT|DELETE|TRUNCATE)\b/)
  assert.doesNotMatch(processor, /as any\b/)
})

test('avatar-mirror is one hourly local schedule behind a global lease', () => {
  assert.match(jobNames, /AVATAR_MIRROR:\s*['"]maint:avatar-mirror['"]/)
  assert.match(
    maintenanceSchedules,
    /id: 'maint:avatar-mirror',\s*name: INGEST_JOB\.AVATAR_MIRROR,\s*everyMs: 3600_000,\s*standby: false,/
  )
  assert.equal(maintenanceSchedules.match(/INGEST_JOB\.AVATAR_MIRROR/g)?.length, 1)
  // The scheduler registers maintenance jobs only from that table.
  assert.doesNotMatch(scheduler, /AVATAR_MIRROR|maint:avatar-mirror/)
  assert.match(sourceJobRouting, /\[INGEST_JOB\.AVATAR_MIRROR\]: 'avatar-mirror',/)
})

test('ingest worker runs avatar-mirror through the leased route like every other job', () => {
  const routeStart = ingestWorker.indexOf('async function route(')
  const routeEnd = ingestWorker.indexOf('async function routeTierC(', routeStart)
  assert.ok(routeStart >= 0 && routeEnd > routeStart)
  assert.doesNotMatch(ingestWorker.slice(routeStart, routeEnd), /AVATAR_MIRROR/)

  const runJobStart = ingestWorker.indexOf('async function runJob(')
  const runJobSource = ingestWorker.slice(runJobStart, routeStart)
  const avatarCase = runJobSource.indexOf('case INGEST_JOB.AVATAR_MIRROR:')
  const nextCase = runJobSource.indexOf('case INGEST_JOB.MAINTENANCE:', avatarCase)
  assert.ok(avatarCase >= 0 && nextCase > avatarCase)
  assert.match(
    runJobSource.slice(avatarCase, nextCase),
    /await import\('\.\/ingest\/processors\/avatar-mirror'\)[\s\S]*return processAvatarMirror\(job\)/
  )
  assert.equal(ingestWorker.match(/processors\/avatar-mirror/g)?.length, 1)
})

test('the public avatar proxy stays unpublished', () => {
  assert.match(proxyPublication, /export const V1_AVATAR_PROXY_PUBLISHED = false as const/)
  assert.doesNotMatch(processor, /\/api\/avatar/)
})
