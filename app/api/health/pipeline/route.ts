/**
 * Pipeline Health API - designed for external monitoring (OpenClaw,
 * .github/workflows/health-monitor.yml) and the admin pipeline page.
 *
 * GET /api/health/pipeline
 * Returns per-platform fetch freshness from the worker-written registry
 * (RPC get_platform_freshness → arena.sources × arena.leaderboard_snapshots)
 * and an overall pipeline health status.
 *
 * D-06 (#1224): the former per-job fields (`jobs`, `stats`, `recentFailures`,
 * summary job counts and 7d success rate, platform `avgCount`) came from
 * `pipeline_logs`, whose only writer is the cron wrapper that returns 410
 * under V1. They froze at the moment cron stopped and looked healthy, so they
 * were removed rather than served stale.
 *
 * Auth: Requires CRON_SECRET or service role key
 */

import { NextRequest, NextResponse } from 'next/server'
import { EXCHANGE_CONFIG } from '@/lib/constants/exchanges'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { tieredGet, tieredSet } from '@/lib/cache/redis-layer'
import { getFireAndForgetStats, logger } from '@/lib/utils/logger'
import { verifyAdminAuthResult, type AdminAuthResult } from '@/lib/auth/verify-service-auth'
import { getRateLimitStats } from '@/lib/ratelimit/TokenBucket'
import {
  buildPlatformHealth,
  classifyPlatformHealth,
  type PlatformFreshnessRow,
  type PlatformHealth,
} from '@/lib/services/platform-health'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

// The shortest production caller aborts at 15s. Every phase consumes one shared
// absolute handler budget instead of adding independent sequential ceilings.
const HANDLER_DEADLINE_MS = 9_500
const RESPONSE_RESERVE_MS = 250
const CACHE_READ_DEADLINE_MS = 1_000
const ADMIN_AUTH_DEADLINE_MS = 3_000
const DATABASE_QUERY_DEADLINE_MS = 7_500
const PLATFORM_HEALTH_DEADLINE_MS = 8_000
const COMPUTE_DEADLINE_MS = 9_000

interface RequestDeadline {
  signal: AbortSignal
  remaining: (phaseCapMs: number) => number
  close: () => void
}

function createRequestDeadline(): RequestDeadline {
  const controller = new AbortController()
  const deadlineAt = Date.now() + HANDLER_DEADLINE_MS
  const timeout = setTimeout(
    () => controller.abort(new Error('pipeline health deadline exceeded')),
    HANDLER_DEADLINE_MS
  )

  return {
    signal: controller.signal,
    remaining: (phaseCapMs) =>
      Math.max(0, Math.min(phaseCapMs, deadlineAt - Date.now() - RESPONSE_RESERVE_MS)),
    close: () => {
      clearTimeout(timeout)
      if (!controller.signal.aborted)
        controller.abort(new Error('pipeline health response complete'))
    },
  }
}

function buildUnavailableSnapshot(
  code: string,
  message: string,
  unavailableAuthority = 'pipeline_database'
) {
  return {
    status: 'critical' as const,
    timestamp: new Date().toISOString(),
    summary: {
      platformHealthy: 0,
      platformWarning: 0,
      platformCritical: 0,
      platformNeverFetched: 0,
      totalPlatforms: 0,
      backgroundFailureCount: 0,
      circuitsOpen: 0,
      circuitsHalfOpen: 0,
      hotRateLimitedExchanges: 0,
    },
    platformHealth: [],
    authority: { status: 'unavailable' as const, unavailable: [unavailableAuthority] },
    backgroundFailures: [],
    circuits: { states: {}, open: [], halfOpen: [], total: 0 },
    rateLimits: { perExchange: {}, hotExchanges: [] },
    error: { code, message },
  }
}

/**
 * Start an operation lazily with a linked AbortSignal and return its fallback
 * when either the phase cap or the request's absolute deadline is exhausted.
 */
async function withDeadline<T>(
  deadline: RequestDeadline,
  phaseCapMs: number,
  fallback: T,
  label: string,
  operation: (signal: AbortSignal) => PromiseLike<T>,
  parentSignal: AbortSignal = deadline.signal
): Promise<T> {
  const ms = deadline.remaining(phaseCapMs)
  if (ms <= 0 || deadline.signal.aborted || parentSignal.aborted) {
    logger.warn(`[health/pipeline] ${label} skipped because the request deadline is exhausted`)
    return fallback
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const controller = new AbortController()
    const parentSignals =
      parentSignal === deadline.signal ? [deadline.signal] : [deadline.signal, parentSignal]
    const abortListeners = parentSignals.map((signal) => {
      const listener = () => {
        if (!controller.signal.aborted) controller.abort(signal.reason)
        if (!settled) {
          settled = true
          cleanup()
          resolve(fallback)
        }
      }
      signal.addEventListener('abort', listener, { once: true })
      return { signal, listener }
    })
    const cleanup = () => {
      clearTimeout(timeout)
      for (const { signal, listener } of abortListeners) {
        signal.removeEventListener('abort', listener)
      }
    }
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true
        controller.abort(new Error(`${label} deadline exceeded`))
        cleanup()
        logger.warn(`[health/pipeline] ${label} exceeded ${ms}ms, returning fallback`)
        resolve(fallback)
      }
    }, ms)

    Promise.resolve()
      .then(() => operation(controller.signal))
      .then(
        (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        },
        (error: unknown) => {
          if (settled) return
          settled = true
          cleanup()
          reject(error)
        }
      )
  })
}

/**
 * Check per-platform data health from the active arena source registry.
 */
async function getPlatformHealthData(
  deadline: RequestDeadline,
  parentSignal: AbortSignal
): Promise<PlatformHealth[]> {
  const supabase = getSupabaseAdmin()
  const now = Date.now()

  // get_platform_freshness() returns FETCH freshness per source from
  // arena.leaderboard_snapshots.scraped_at (when last crawled) — not score
  // freshness, which would false-alert sources that fetched but weren't scored.
  // (Migrated off retiring trader_latest 2026-06-15; RPC keyed by legacy alias.)
  // ROOT CAUSE FIX (2026-04-09): the query keeps its own deadline so the
  // overall response still returns within the external monitor budget.
  const lbLatestRes = await withDeadline(
    deadline,
    DATABASE_QUERY_DEADLINE_MS,
    { data: null, error: new Error('platform freshness query timed out') },
    'platform_freshness',
    (signal) =>
      supabase
        .rpc('get_platform_freshness')
        .abortSignal(signal)
        .then(
          ({
            data,
            error,
          }): {
            data: PlatformFreshnessRow[] | null
            error: unknown
          } => ({ data, error })
        ),
    parentSignal
  )

  if (lbLatestRes.error || !lbLatestRes.data?.length) {
    throw new Error('active platform freshness authority is unavailable')
  }

  // The RPC returns one row for every active registry source, including
  // latest=null when a genuinely active source has never produced a snapshot.
  // Its rows are the complete platform authority: do not merge them with
  // SOURCES_WITH_DATA, which is historical and intentionally includes no
  // lifecycle state.
  return buildPlatformHealth({
    freshnessRows: lbLatestRes.data || [],
    now,
    getDisplayName: (platform) => {
      const config = EXCHANGE_CONFIG[platform as keyof typeof EXCHANGE_CONFIG]
      return config?.name || platform
    },
  })
}

export async function GET(req: NextRequest) {
  const deadline = createRequestDeadline()
  try {
    let authResult: AdminAuthResult | { status: 'timed_out' }
    try {
      authResult = await withDeadline<AdminAuthResult | { status: 'timed_out' }>(
        deadline,
        ADMIN_AUTH_DEADLINE_MS,
        { status: 'timed_out' },
        'admin authentication',
        (signal) => verifyAdminAuthResult(req, { signal })
      )
    } catch (err) {
      const internalMessage = err instanceof Error ? err.message : String(err)
      logger.error('[health/pipeline] Admin authentication authority failed', {
        error: internalMessage,
      })
      const message = 'Pipeline health authentication authority is unavailable'
      return NextResponse.json(
        buildUnavailableSnapshot('PIPELINE_AUTH_UNAVAILABLE', message, 'admin_auth'),
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Cache': 'MISS', 'X-Degraded': '1' },
        }
      )
    }
    if (authResult.status === 'timed_out') {
      const message = `Pipeline health authentication authority timed out after ${ADMIN_AUTH_DEADLINE_MS}ms`
      return NextResponse.json(
        buildUnavailableSnapshot('PIPELINE_AUTH_TIMEOUT', message, 'admin_auth'),
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Cache': 'MISS', 'X-Degraded': '1' },
        }
      )
    }
    if (authResult.status === 'unavailable') {
      logger.error('[health/pipeline] Admin authentication authority failed', {
        error:
          authResult.error instanceof Error ? authResult.error.message : String(authResult.error),
      })
      const message = 'Pipeline health authentication authority is unavailable'
      return NextResponse.json(
        buildUnavailableSnapshot('PIPELINE_AUTH_UNAVAILABLE', message, 'admin_auth'),
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store', 'X-Cache': 'MISS', 'X-Degraded': '1' },
        }
      )
    }
    if (authResult.status === 'invalid') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Cache the entire health response for 2 minutes (health data doesn't change fast).
    //
    // ROOT CAUSE FIX (2026-04-09): previously used tieredGetOrSet which cached
    // EVERY response — including degraded ones where per-query deadlines fired
    // and returned empty fallbacks. A single transient PostgREST schema cache
    // blip would poison the cache for 15 minutes, making status=critical stick
    // around long after the underlying issue resolved.
    //
    // Fix: read cache first; if miss, compute; if computed result is degraded
    // (all queries returned empty fallbacks), return directly WITHOUT writing
    // to cache so the next request retries the underlying queries.
    // Cache key bumped 2026-04-09 v3 to bust the previous degraded entries
    // that got persisted before the OR-based degraded check landed (v2 used
    // AND which let partially-degraded responses through).
    // v4 (2026-04-16): added `circuits` field and circuit-based status
    // escalation; bump to avoid serving cached responses without circuit data.
    // v5 (2026-04-16): added `rateLimits` field + hot-exchange escalation.
    // v6 (2026-07-18): platform membership now comes from active arena.sources;
    // discard v5 entries that still contain retired/inactive static sources.
    // v7 (2026-07-28): cache entries must carry an explicit authority verdict;
    // never reuse a snapshot that masked an empty database result as healthy.
    // v8 (D-06 #1224): frozen pipeline_logs job fields removed from the shape.
    const CACHE_KEY = 'api:health:pipeline:v8'
    const cached = await withDeadline(
      deadline,
      CACHE_READ_DEADLINE_MS,
      { data: null, layer: null },
      'cache read',
      () => tieredGet(CACHE_KEY, 'warm')
    )
    if (cached.data !== null) {
      // Defensive: even on cache hit, validate the cached entry isn't degraded.
      // An empty platform list == degraded (the active registry has 30+
      // sources; legitimately empty is impossible).
      const cachedTyped = cached.data as {
        platformHealth?: unknown[]
        authority?: { status?: string }
      }
      const cachedDegraded =
        (cachedTyped?.platformHealth?.length ?? 0) === 0 ||
        cachedTyped?.authority?.status !== 'available'
      if (!cachedDegraded) {
        return NextResponse.json(cached.data, {
          headers: { 'Cache-Control': 'no-store', 'X-Cache': 'HIT' },
        })
      }
      // Fall through to recompute; degraded cache entries are ignored.
    }

    const compute = async (parentSignal: AbortSignal) => {
      // Hard per-query deadline: if the registry query gets stuck, we still
      // return a structured response instead of hanging the monitor's fetch.
      const platformHealth = await withDeadline<PlatformHealth[] | null>(
        deadline,
        PLATFORM_HEALTH_DEADLINE_MS,
        null,
        'getPlatformHealthData',
        (signal) => getPlatformHealthData(deadline, signal),
        parentSignal
      )

      if (platformHealth === null) {
        throw new Error('active platform health computation timed out')
      }

      // Platform health summary
      const platformHealthy = platformHealth.filter((p) => p.status === 'healthy').length
      const platformWarning = platformHealth.filter((p) => p.status === 'warning').length
      const platformCritical = platformHealth.filter((p) => p.status === 'critical').length
      const platformNeverFetched = platformHealth.filter((p) => p.lastUpdate === null).length
      const platformStatus = classifyPlatformHealth(platformHealth)
      const unavailableAuthorities = [
        ...(platformHealth.length === 0 ? ['platform_freshness'] : []),
      ]

      let overallStatus: 'healthy' | 'degraded' | 'critical' = 'healthy'
      if (unavailableAuthorities.length > 0 || platformStatus === 'critical') {
        overallStatus = 'critical'
      } else if (platformStatus === 'degraded' || platformWarning > platformHealth.length * 0.3) {
        overallStatus = 'degraded'
      }

      // Background task failures — surface silent fireAndForget errors that
      // would otherwise only live in the serverless instance's memory. Only
      // labels with >= 3 failures (the escalation threshold) are included —
      // single transient failures are expected and not actionable.
      // Retro 2026-04-09: OpenClaw never saw these before this change.
      const rawFfStats = getFireAndForgetStats()
      const backgroundFailures = Object.entries(rawFfStats)
        .filter(([, s]) => s.count >= 3)
        .map(([label, s]) => ({
          label,
          count: s.count,
          lastError: s.lastError,
          lastAt: s.lastAt,
        }))
        .sort((a, b) => b.count - a.count)

      // Escalate status if many silent background failures detected
      if (backgroundFailures.length >= 5 && overallStatus === 'healthy') {
        overallStatus = 'degraded'
      }

      // ENDGAME (ARENA_DATA_SPEC v1.2): legacy connector circuit breakers
      // deleted with lib/connectors — the new ingest pipeline tracks failures
      // in arena.leaderboard_snapshots / freshness-sentinel instead. Keep the
      // response shape for OpenClaw consumers; always empty now.
      const rawCircuits: Record<string, string> = {}
      const circuits = {
        states: rawCircuits,
        open: Object.entries(rawCircuits)
          .filter(([, s]) => s === 'open')
          .map(([p]) => p),
        halfOpen: Object.entries(rawCircuits)
          .filter(([, s]) => s === 'half_open')
          .map(([p]) => p),
        total: Object.keys(rawCircuits).length,
      }

      // Any open circuit is at minimum a degraded state. 2+ open circuits
      // suggests systemic issue (upstream outage, our IP blocked, etc.) →
      // critical.
      if (circuits.open.length >= 2) {
        overallStatus = 'critical'
      } else if (circuits.open.length >= 1 && overallStatus === 'healthy') {
        overallStatus = 'degraded'
      }

      // Rate-limit stats per exchange. Denial rate > 10% means we're hitting
      // upstream throttles — useful early signal before circuit breakers
      // trip. In-memory (resets on cold start) so a fresh instance shows
      // empty. Surfaces `hotExchanges` (> 10% denial + at least 20 calls).
      const rawRateLimits = getRateLimitStats()
      const hotExchanges = Object.entries(rawRateLimits)
        .filter(([, s]) => s.denialRate > 10 && s.allowed + s.denied >= 20)
        .map(([exchange, s]) => ({ exchange, ...s }))
        .sort((a, b) => b.denialRate - a.denialRate)
      const rateLimits = {
        perExchange: rawRateLimits,
        hotExchanges,
      }

      // Escalate if multiple exchanges are hot (our IPs or keys are likely
      // being throttled across the board).
      if (hotExchanges.length >= 3 && overallStatus === 'healthy') {
        overallStatus = 'degraded'
      }

      return {
        status: overallStatus,
        timestamp: new Date().toISOString(),
        summary: {
          platformHealthy,
          platformWarning,
          platformCritical,
          platformNeverFetched,
          totalPlatforms: platformHealth.length,
          backgroundFailureCount: backgroundFailures.length,
          circuitsOpen: circuits.open.length,
          circuitsHalfOpen: circuits.halfOpen.length,
          hotRateLimitedExchanges: hotExchanges.length,
        },
        platformHealth,
        authority: {
          status:
            unavailableAuthorities.length > 0 ? ('unavailable' as const) : ('available' as const),
          unavailable: unavailableAuthorities,
        },
        backgroundFailures,
        circuits,
        rateLimits,
      }
    }

    const result = await withDeadline<Awaited<ReturnType<typeof compute>> | null>(
      deadline,
      COMPUTE_DEADLINE_MS,
      null,
      'complete pipeline health computation',
      (signal) => compute(signal)
    )

    if (result === null) {
      const message = 'Pipeline health database authority exceeded the request deadline'
      logger.error('[health/pipeline] ' + message)
      return NextResponse.json(buildUnavailableSnapshot('PIPELINE_HEALTH_TIMEOUT', message), {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'X-Cache': 'MISS', 'X-Degraded': '1' },
      })
    }

    // Detect degraded response → skip cache. The active registry has 30+
    // sources, so a legitimately empty platform list is impossible.
    const isDegraded = result.authority.status === 'unavailable'

    if (!isDegraded) {
      // Fire-and-forget cache write — don't block the response on Redis,
      // but log failures. If this silently fails, every request recomputes
      // the full health snapshot (~dozens of Supabase queries), masking the
      // Redis outage and inflating costs until someone notices.
      tieredSet(CACHE_KEY, result, 'warm', ['pipeline-health']).catch((cacheErr) => {
        logger.warn('[health/pipeline] Failed to cache pipeline health result', {
          error: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
        })
      })
    }

    return NextResponse.json(result, {
      status: isDegraded ? 503 : 200,
      headers: {
        'Cache-Control': 'no-store',
        'X-Cache': 'MISS',
        'X-Degraded': isDegraded ? '1' : '0',
      },
    })
  } catch (err) {
    // This endpoint feeds OpenClaw / admin dashboard / Sentry alerting.
    // A silent 500 with no log means we lose the one monitor that would
    // tell us the monitor itself is broken. Always log.
    logger.error('[health/pipeline] Unhandled error while computing health snapshot', {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    })
    return NextResponse.json(
      buildUnavailableSnapshot(
        'PIPELINE_HEALTH_UNAVAILABLE',
        'Pipeline health authority is unavailable'
      ),
      {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'X-Cache': 'MISS', 'X-Degraded': '1' },
      }
    )
  } finally {
    deadline.close()
  }
}
