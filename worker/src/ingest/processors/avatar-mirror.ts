/**
 * Avatar mirror (#951): copy exchange avatars of traders on the published
 * boards into our own `trader-avatars` Storage bucket and record the public
 * URL in arena.traders.avatar_url_mirror. The website only renders that mirror
 * (lib/utils/avatar.ts withholds exchange CDN URLs), so a trader without one
 * shows an initial letter.
 *
 * Bounded on every axis:
 *   - only traders ranked within AVATAR_MIRROR_RANK_DEPTH on the public 7D /
 *     30D / 90D boards, best rank first;
 *   - at most AVATAR_MIRROR_BATCH downloads per run, paced, with a per-download
 *     timeout and a whole-run deadline;
 *   - downloads only from the exact-host allowlist in
 *     lib/ingest/avatar-mirror-policy.ts, over https, with every redirect hop
 *     re-validated and private addresses rejected (lib/utils/safe-fetch.ts);
 *   - body capped while streaming; Content-Type and magic bytes both checked.
 *
 * The validated bytes are stored unchanged: `sharp` is a devDependency and is
 * not installed for the worker, so there is no re-encode step.
 *
 * Idempotent: a trader with a mirror is never selected again, and a failed
 * download is stamped in meta so it is retried after RETRY_AFTER_HOURS rather
 * than every run.
 *
 * Credentials (worker/.env):
 *   - AVATAR_MIRROR_ENABLED=1: required before anything is read, downloaded or
 *     written. A worker release alone must not start contacting exchange CDNs.
 *   - NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY: Storage upload (the
 *     pair RAW storage already uses).
 */

import { createHash } from 'node:crypto'
import type { Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getIngestPool } from '@/lib/ingest/db'
import {
  AVATAR_MIRROR_MAX_BYTES,
  isAllowedAvatarMirrorUrl,
  selectAvatarMirrorBatch,
  isAcceptableAvatarContentType,
  validateAvatarContent,
  type AvatarMirrorCandidate,
} from '@/lib/ingest/avatar-mirror-policy'
import { readBodyCapped, safeFetch, SafeFetchError } from '@/lib/utils/safe-fetch'

export const AVATAR_MIRROR_BUCKET = 'trader-avatars'
export const AVATAR_MIRROR_DEFAULT_BATCH = 200
export const AVATAR_MIRROR_MAX_BATCH = 500
export const AVATAR_MIRROR_DEFAULT_RANK_DEPTH = 2000
export const AVATAR_MIRROR_MAX_RANK_DEPTH = 5000
/** Pause between downloads: at most ~4 requests/s across all exchange CDNs. */
export const AVATAR_MIRROR_PACING_MS = 250
export const AVATAR_MIRROR_DOWNLOAD_TIMEOUT_MS = 10_000
export const AVATAR_MIRROR_UPLOAD_TIMEOUT_MS = 30_000
/** Whole-run budget; the hourly schedule picks up whatever is left. */
export const AVATAR_MIRROR_DEADLINE_MS = 10 * 60_000
export const AVATAR_MIRROR_RETRY_AFTER_HOURS = 24
/** The board read must stay cheap on the shared database. */
export const AVATAR_MIRROR_SELECT_TIMEOUT_MS = 30_000
/** Stop the run when our own Storage keeps refusing uploads. */
export const AVATAR_MIRROR_MAX_CONSECUTIVE_UPLOAD_FAILURES = 5

export interface AvatarMirrorResult {
  mirrored: number
  failed: number
  /** Why the run did nothing, when it did nothing. */
  skipped?: 'disabled'
  selected?: number
  deferred?: number
  skippedDefault?: number
  skippedInvalidUrl?: number
  skippedHosts?: Record<string, number>
  stoppedBy?: 'deadline' | 'storage_failures'
}

export type AvatarDownload =
  | { ok: true; bytes: Uint8Array; mime: string; extension: string }
  | { ok: false; reason: string }

interface QueryClient {
  query<R = unknown>(text: string, values?: readonly unknown[]): Promise<{ rows: R[] }>
  release(): void
}

export interface AvatarMirrorDeps {
  connect: () => Promise<QueryClient>
  query: (text: string, values: readonly unknown[]) => Promise<unknown>
  download: (url: URL) => Promise<AvatarDownload>
  /** Stores the bytes and returns the public URL. */
  upload: (path: string, bytes: Uint8Array, mime: string) => Promise<string>
  sleep: (ms: number) => Promise<void>
  now: () => number
  batchSize: number
  rankDepth: number
}

function boundedInt(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw === '') return fallback
  const value = /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`[avatar-mirror] expected a positive integer, got "${raw}"`)
  }
  return Math.min(value, max)
}

/**
 * Traders on the public boards that have an origin avatar and no mirror.
 * `public.public_ranked_leaderboard` is the same view the website reads, so
 * "published" means exactly what visitors can see. Each season is read
 * down to rank $1 (production EXPLAIN 12-18: the view expands per source via
 * its (season_id, source, source_trader_id) keys, about 230 ms per run). The depth is a rank,
 * not a row count: the view carries more than one row per rank (the USD and
 * USDx boards rank separately), so a row LIMIT of $1 stopped at about rank
 * $1/2 (#1641). LIMIT $1 * 4 stays as a hard cap on rows.
 *
 * The board's `source` is the public name, which for many sources is
 * arena.sources.meta.legacy_platform rather than the slug (gate_futures is
 * published as gateio, bybit_copytrade as bybit, ...). Joining on the slug
 * alone would silently skip every such source.
 */
export const AVATAR_MIRROR_CANDIDATES_SQL = `
WITH board AS (
  (SELECT source, source_trader_id, rank
     FROM public.public_ranked_leaderboard
    WHERE season_id = '7D' AND rank IS NOT NULL AND rank <= $1::int
    ORDER BY rank LIMIT $1::int * 4)
  UNION ALL
  (SELECT source, source_trader_id, rank
     FROM public.public_ranked_leaderboard
    WHERE season_id = '30D' AND rank IS NOT NULL AND rank <= $1::int
    ORDER BY rank LIMIT $1::int * 4)
  UNION ALL
  (SELECT source, source_trader_id, rank
     FROM public.public_ranked_leaderboard
    WHERE season_id = '90D' AND rank IS NOT NULL AND rank <= $1::int
    ORDER BY rank LIMIT $1::int * 4)
),
best AS (
  SELECT source, source_trader_id, MIN(rank) AS best_rank
    FROM board
   GROUP BY source, source_trader_id
)
SELECT t.id,
       s.slug AS source_slug,
       t.exchange_trader_id,
       t.avatar_url_origin,
       b.best_rank
  FROM best b
  JOIN arena.sources s
    ON COALESCE(NULLIF(pg_catalog.btrim(s.meta->>'legacy_platform'), ''), s.slug) = b.source
  JOIN arena.traders t
    ON t.source_id = s.id
   AND t.exchange_trader_id = b.source_trader_id
 WHERE t.avatar_url_origin IS NOT NULL
   AND t.avatar_url_mirror IS NULL
   AND COALESCE((t.meta->>'avatar_mirror_failed_at')::timestamptz, 'epoch'::timestamptz)
       < now() - make_interval(hours => $2::int)
 ORDER BY b.best_rank, t.id`

const MARK_MIRRORED_SQL = `
UPDATE arena.traders
   SET avatar_url_mirror = $2,
       meta = (meta - 'avatar_mirror_failed_at' - 'avatar_mirror_failed_reason')
              || jsonb_build_object('avatar_mirrored_at', now()::text)
 WHERE id = $1
   AND avatar_url_mirror IS NULL`

const MARK_FAILED_SQL = `
UPDATE arena.traders
   SET meta = meta || jsonb_build_object(
         'avatar_mirror_failed_at', now()::text,
         'avatar_mirror_failed_reason', $2::text)
 WHERE id = $1
   AND avatar_url_mirror IS NULL`

async function selectCandidates(deps: AvatarMirrorDeps): Promise<AvatarMirrorCandidate[]> {
  const client = await deps.connect()
  try {
    await client.query('BEGIN READ ONLY')
    await client.query(`SET LOCAL statement_timeout = ${AVATAR_MIRROR_SELECT_TIMEOUT_MS}`)
    const { rows } = await client.query<AvatarMirrorCandidate>(AVATAR_MIRROR_CANDIDATES_SQL, [
      deps.rankDepth,
      AVATAR_MIRROR_RETRY_AFTER_HOURS,
    ])
    await client.query('COMMIT')
    return rows
  } catch (error) {
    console.error(
      '[avatar-mirror] board candidate read failed:',
      error instanceof Error ? error.message : error
    )
    await client.query('ROLLBACK').catch((rollbackError: unknown) => {
      console.error(
        '[avatar-mirror] rollback after failed candidate read also failed:',
        rollbackError instanceof Error ? rollbackError.message : rollbackError
      )
    })
    throw error
  } finally {
    client.release()
  }
}

/** Storage object path: stable per trader, so a re-run overwrites in place. */
export function avatarMirrorObjectPath(
  sourceSlug: string,
  exchangeTraderId: string,
  extension: string
): string {
  if (!/^[a-z0-9_-]{1,64}$/.test(sourceSlug)) {
    throw new Error(`[avatar-mirror] unexpected source slug "${sourceSlug}"`)
  }
  const hash = createHash('sha1').update(exchangeTraderId).digest('hex')
  return `${sourceSlug}/${hash}.${extension}`
}

/** Run one bounded mirror pass. All I/O comes from `deps`. */
export async function runAvatarMirror(deps: AvatarMirrorDeps): Promise<AvatarMirrorResult> {
  const startedAt = deps.now()
  const candidates = await selectCandidates(deps)
  const selection = selectAvatarMirrorBatch(candidates, deps.batchSize)
  const result: AvatarMirrorResult = {
    mirrored: 0,
    failed: 0,
    selected: selection.batch.length,
    deferred: selection.deferred,
    skippedDefault: selection.skippedDefault,
    skippedInvalidUrl: selection.skippedInvalidUrl,
    skippedHosts: selection.skippedHosts,
  }

  const write = async (sql: string, values: readonly unknown[], what: string) => {
    try {
      await deps.query(sql, values)
    } catch (error) {
      // A database that refuses writes will refuse the next one too: report
      // and fail the job instead of downloading avatars we cannot record.
      console.error(
        `[avatar-mirror] ${what} failed:`,
        error instanceof Error ? error.message : error
      )
      throw error
    }
  }

  let consecutiveUploadFailures = 0
  for (const [index, { row, url }] of selection.batch.entries()) {
    if (deps.now() - startedAt >= AVATAR_MIRROR_DEADLINE_MS) {
      result.stoppedBy = 'deadline'
      result.deferred = (result.deferred ?? 0) + (selection.batch.length - index)
      break
    }
    if (index > 0) await deps.sleep(AVATAR_MIRROR_PACING_MS)
    const label = `${row.source_slug}/${row.exchange_trader_id}`

    let downloaded: AvatarDownload
    try {
      downloaded = await deps.download(url)
    } catch (error) {
      const reason =
        error instanceof SafeFetchError
          ? `fetch_${error.code}`
          : error instanceof Error && error.name === 'TimeoutError'
            ? 'timeout'
            : 'network_error'
      downloaded = { ok: false, reason }
      console.warn(
        `[avatar-mirror] ${label}: ${reason}:`,
        error instanceof Error ? error.message : error
      )
    }
    if (!downloaded.ok) {
      result.failed += 1
      await write(MARK_FAILED_SQL, [row.id, downloaded.reason], `failure stamp for ${label}`)
      continue
    }

    let publicUrl: string
    try {
      publicUrl = await deps.upload(
        avatarMirrorObjectPath(row.source_slug, row.exchange_trader_id, downloaded.extension),
        downloaded.bytes,
        downloaded.mime
      )
      consecutiveUploadFailures = 0
    } catch (error) {
      // Our own Storage failed, not the origin: do not stamp the trader, so
      // the next run retries it.
      result.failed += 1
      consecutiveUploadFailures += 1
      console.error(
        `[avatar-mirror] ${label}: upload failed:`,
        error instanceof Error ? error.message : error
      )
      if (consecutiveUploadFailures >= AVATAR_MIRROR_MAX_CONSECUTIVE_UPLOAD_FAILURES) {
        result.stoppedBy = 'storage_failures'
        break
      }
      continue
    }

    await write(MARK_MIRRORED_SQL, [row.id, publicUrl], `mirror URL write for ${label}`)
    result.mirrored += 1
  }

  console.log(`[avatar-mirror] ${JSON.stringify(result)}`)
  return result
}

/** Download one avatar through the SSRF-safe fetch and validate the body. */
export async function downloadAvatar(url: URL): Promise<AvatarDownload> {
  const signal = AbortSignal.timeout(AVATAR_MIRROR_DOWNLOAD_TIMEOUT_MS)
  const { response } = await safeFetch(url.href, {
    isAllowed: isAllowedAvatarMirrorUrl,
    maxRedirects: 2,
    signal,
    init: () => ({ headers: { accept: 'image/*' } }),
  })
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, reason: `http_${response.status}` }
  }
  const contentType = response.headers.get('content-type')
  if (!isAcceptableAvatarContentType(contentType)) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, reason: 'not_image_content_type' }
  }
  const bytes = await readBodyCapped(response, AVATAR_MIRROR_MAX_BYTES)
  const verdict = validateAvatarContent(contentType, bytes)
  if (!verdict.ok) return { ok: false, reason: verdict.reason }
  return { ok: true, bytes, mime: verdict.mime, extension: verdict.extension }
}

function buildUpload(): AvatarMirrorDeps['upload'] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('[avatar-mirror] NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
  }
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(AVATAR_MIRROR_UPLOAD_TIMEOUT_MS) }),
    },
  })
  return async (path, bytes, mime) => {
    const bucket = client.storage.from(AVATAR_MIRROR_BUCKET)
    const { error } = await bucket.upload(path, bytes, {
      contentType: mime,
      cacheControl: '86400',
      upsert: true,
    })
    if (error) throw new Error(`upload failed: ${error.message}`)
    return bucket.getPublicUrl(path).data.publicUrl
  }
}

export async function processAvatarMirror(_job: Job): Promise<AvatarMirrorResult> {
  if (process.env.AVATAR_MIRROR_ENABLED !== '1') {
    console.log('[avatar-mirror] AVATAR_MIRROR_ENABLED is not 1; nothing read or downloaded')
    return { mirrored: 0, failed: 0, skipped: 'disabled' }
  }
  const batchSize = boundedInt(
    process.env.AVATAR_MIRROR_BATCH,
    AVATAR_MIRROR_DEFAULT_BATCH,
    AVATAR_MIRROR_MAX_BATCH
  )
  const rankDepth = boundedInt(
    process.env.AVATAR_MIRROR_RANK_DEPTH,
    AVATAR_MIRROR_DEFAULT_RANK_DEPTH,
    AVATAR_MIRROR_MAX_RANK_DEPTH
  )
  const upload = buildUpload()
  const pool = getIngestPool()
  return runAvatarMirror({
    connect: () => pool.connect(),
    query: (text, values) => pool.query(text, [...values]),
    download: downloadAvatar,
    upload,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    batchSize,
    rankDepth,
  })
}
