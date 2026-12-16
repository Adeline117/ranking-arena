/**
 * gTrade (Gains Network) on-chain adapter (spec §7 #34, §11.20).
 *
 * PURE HTTP — no Playwright. The gains.trade leaderboard is backed by
 * backend-global.gains.trade (verified by live capture 2026-06-12; the
 * legacy backend-arbitrum /leaderboard endpoint is dead since 2026-04).
 *
 * Surfaces:
 *   Tier A  GET {base}/api/leaderboard/all?chainId — ONE response carries
 *           ALL TF boards keyed "1"/"7"/"30"/"90" (the site's #7/#30/#90
 *           URL hashes select client-side) → memoized per session so the
 *           three TF crawls share a single download. 25 rows per TF.
 *   Tier B/C GET /api/personal-trading-history/{addr}/stats (lifetime) +
 *           /api/personal-trading-history/{addr}?cursor (trades table,
 *           newest→oldest, id cursor) — per-TF stats are aggregated BY US
 *           from the trades table (spec §11.20); the trades crawl is
 *           memoized per (session, trader) so 3 TFs cost one crawl.
 *   orders  The same trades table as an append-only history surface.
 *
 * Chain: meta.chain_id (default 42161 / Arbitrum — the main gTrade chain;
 * Polygon/Base boards would be separate sources rows).
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type {
  HistoryKind,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../core/types'
import {
  registerAdapter,
  type ProfileFetchIntent,
  type ProfileFetchOptions,
  type SourceAdapter,
} from '../../core/adapter'
import type {
  ContinuableHistoryKind,
  HistoryContinuationCapability,
} from '../../core/history-continuation'
import type { FetchSession } from '../../fetch/types'
import { BlockedUpstreamError, isBlockedStatus } from '../../fetch/rate-limiter'
import {
  captureNumericLeaderboard,
  type JsonFetcher,
  type LeaderboardCapture,
  type NumericLeaderboardPageMeta,
} from '../../fetch/capture'
import { allowlistedPublicRequest } from '../../fetch/replay-capture'
import type { LeaderboardExhaustionDeclaration } from '../../acquisition-exhaustion'
import { HistoryPageCapReachedError } from '../../core/history-page-cap'
import {
  parseGtradeHistory,
  parseGtradeLeaderboardPage,
  parseGtradePositions,
  parseGtradeProfile,
  unmatchedGtradeCloseKeys,
} from './parsers'
import {
  fetchGtradeTradesWindow,
  GtradeTradesFetchError,
  GTRADE_TRADES_HORIZON_DAYS,
  type GtradeTradesSnapshot,
} from './trades-fetch'

const API_BASE = 'https://backend-global.gains.trade/api'
const DEFAULT_PROFILE_TRADES_MAX_PAGES = 25
const INTERACTIVE_PROFILE_TRADES_MAX_PAGES = 5

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

function chainId(src: SourceRow): string {
  return String(src.meta.chain_id ?? '42161')
}

/** Paced plain-HTTP GET; 401/403/429 feed the gate's backoff. */
async function fetchJson(session: FetchSession, url: string): Promise<unknown> {
  return session.paced(async () => {
    const res = await fetch(url, { headers: { accept: 'application/json' } })
    if (isBlockedStatus(res.status)) throw new BlockedUpstreamError(res.status, url)
    if (!res.ok) throw new Error(`[gtrade] HTTP ${res.status} from ${url}`)
    return res.json()
  })
}

// ── Tier A: attempt-bound capture ──

/**
 * Reviewed exhaustion contract (registered in
 * arena.leaderboard_exhaustion_contracts for `gtrade`).
 *
 * GET /api/leaderboard/{7|30|90}?chainId answers one window's whole board as a
 * bare JSON array: the top 25 wallets by USD PnL, which is the board gains.trade
 * publishes (spec #34: 35 wallets across the three windows). It has no
 * pagination: limit/offset/page are ignored (public probe 2026-11-30:
 * identical bytes for page=1 and page=2, 25 distinct addresses per window, the
 * same set as /api/leaderboard/all). The single response is therefore short
 * against sources.page_size, a declared ceiling far above the board, and a
 * re-read must return the same wallets (two reads 2026-11-30: identical bytes).
 * Complete means the whole published board, not every gTrade wallet.
 */
export const GTRADE_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze({
  completeness_mode: 'exhausted' as const,
  list_path: [],
  row_key_path: ['address'],
  end_signal: { kind: 'short_page' as const },
  board_version: { kind: 'first_page_reread' as const },
  max_duplicate_rows: 0,
})

/** sources.page_size the capture requires: the row ceiling of one response. */
export const GTRADE_LEADERBOARD_PAGE_SIZE = 1_000

/**
 * The numeric capture binds every request to a 1-based page in its public
 * request, so the request carries `page=1`, which the endpoint ignores. Only
 * page 1 is ever requested (safetyPageCap 1; the re-read asks for it again).
 */
const BOARD_PAGE_QUERY_KEY = 'page'

function boardRequestUrl(src: SourceRow, timeframe: RankingTimeframe, pageIndex: number): string {
  const url = new URL(
    `${endpoint(src, 'leaderboard_window', `${API_BASE}/leaderboard`)}/${timeframe}`
  )
  url.searchParams.set('chainId', chainId(src))
  url.searchParams.set(BOARD_PAGE_QUERY_KEY, String(pageIndex))
  return url.href
}

/** The whole response is the board: anything but a JSON array of objects is an upstream error. */
function gtradeBoardMeta(payload: unknown): NumericLeaderboardPageMeta {
  if (!Array.isArray(payload)) {
    throw new TypeError('[gtrade] leaderboard response must be a JSON array')
  }
  if (payload.some((row) => row === null || typeof row !== 'object' || Array.isArray(row))) {
    throw new TypeError('[gtrade] leaderboard rows must be JSON objects')
  }
  return {
    rowCount: payload.length,
    reportedPopulation: null,
    reportedPageCount: null,
    reportedCurrentPage: null,
    reportedPageSize: null,
  }
}

function boardFetcher(signal?: AbortSignal): JsonFetcher {
  return async (template) => {
    const response = await fetch(template.url, { headers: template.headers, signal })
    let json: unknown = null
    try {
      json = await response.json()
    } catch {
      // non-JSON body: the capture records it as a failed answer
    }
    return { status: response.status, json }
  }
}

async function captureGtradeLeaderboard(
  session: FetchSession,
  src: SourceRow,
  timeframe: RankingTimeframe,
  options?: { signal?: AbortSignal }
): Promise<LeaderboardCapture> {
  options?.signal?.throwIfAborted()
  if (timeframe !== 7 && timeframe !== 30 && timeframe !== 90) {
    throw new Error(`[gtrade] no board window for ${timeframe}d`)
  }
  if (src.page_size !== GTRADE_LEADERBOARD_PAGE_SIZE) {
    throw new TypeError(
      `[gtrade] leaderboard capture requires page_size ${GTRADE_LEADERBOARD_PAGE_SIZE} (got ${src.page_size})`
    )
  }
  if (src.pagination_kind !== 'numeric') {
    throw new TypeError('[gtrade] leaderboard capture requires numeric sources.pagination_kind')
  }
  return captureNumericLeaderboard({
    session,
    fetcher: boardFetcher(options?.signal),
    signal: options?.signal,
    buildRequest: (pageIndex) => ({
      url: boardRequestUrl(src, timeframe, pageIndex),
      method: 'GET',
      headers: { accept: 'application/json' },
    }),
    projectPublicRequest: allowlistedPublicRequest({ query: ['chainId', BOARD_PAGE_QUERY_KEY] }),
    pageBinding: { location: 'query', key: BOARD_PAGE_QUERY_KEY },
    extractMeta: gtradeBoardMeta,
    pageSize: GTRADE_LEADERBOARD_PAGE_SIZE,
    safetyPageCap: 1,
    exhaustion: GTRADE_LEADERBOARD_EXHAUSTION,
  })
}

// ── Trades crawl, memoized per (session, trader) — 3 TFs share one crawl ──

interface TradesOutcome {
  state: 'fetched' | 'failed'
  snapshot: GtradeTradesSnapshot
  reason: string
}

const tradesCache = new WeakMap<FetchSession, Map<string, Promise<TradesOutcome>>>()

/**
 * Crawl a frozen trades-table snapshot newest→oldest until it strictly
 * covers 90 days, exhausts, or reaches the configured page cap.
 */
function getTrades(
  session: FetchSession,
  src: SourceRow,
  address: string,
  maxPages: number
): Promise<TradesOutcome> {
  let perSession = tradesCache.get(session)
  if (!perSession) {
    perSession = new Map()
    tradesCache.set(session, perSession)
  }
  const cacheKey = `${address}:${maxPages}`
  let cached = perSession.get(cacheKey)
  if (!cached) {
    const asOfTimeMs = Date.now()
    const base = endpoint(src, 'history', `${API_BASE}/personal-trading-history`)
    cached = (async () => {
      try {
        const snapshot = await fetchGtradeTradesWindow(
          async (cursor, limit) => {
            const params = new URLSearchParams({
              chainId: chainId(src),
              limit: String(limit),
              startDate: new Date(
                asOfTimeMs - GTRADE_TRADES_HORIZON_DAYS * 86_400_000
              ).toISOString(),
              endDate: new Date(asOfTimeMs).toISOString(),
            })
            if (cursor !== null) params.set('cursor', String(cursor))
            const url = `${base}/${address}?${params.toString()}`
            return { payload: await fetchJson(session, url), url }
          },
          asOfTimeMs,
          { maxPages }
        )
        return { state: 'fetched', snapshot, reason: snapshot.meta.stopReason }
      } catch (error) {
        if (error instanceof GtradeTradesFetchError) {
          return { state: 'failed', snapshot: error.partial, reason: error.reason }
        }
        throw error
      }
    })()
    perSession.set(cacheKey, cached)
    cached.catch(() => perSession!.delete(cacheKey))
  }
  return cached
}

const PROFILE_FETCH_INTENTS = new Set<ProfileFetchIntent>([
  'scheduled_full',
  'series_only',
  'interactive_deferred',
])

function requireProfileIntent(options: ProfileFetchOptions | undefined): ProfileFetchIntent {
  const intent = options?.intent
  if (!intent || !PROFILE_FETCH_INTENTS.has(intent)) {
    throw new Error('[gtrade] missing or invalid profile fetch intent')
  }
  return intent
}

const gtradeAdapter: SourceAdapter = {
  slug: 'gtrade',
  capabilities: {
    profile: true, // stats endpoint + trades-table aggregation (spec §11.20)
    positions: false, // open-trades is raw on-chain scaled — out of v1
    // M3-3b: closed positions rebuilt from the trades table (pair+tradeIndex
    // open→close pairing) — same fetch as orders, zero extra requests.
    positionHistory: true,
    orders: true, // the trades table itself
    transfers: false,
    copiers: false, // DEX — no copy trading
  },

  /** One verbatim window board per timeframe, re-read once (GTRADE_LEADERBOARD_EXHAUSTION). */
  captureLeaderboard: captureGtradeLeaderboard,

  /** Legacy stream view of the attempt-bound capture (one verbatim page). */
  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await captureGtradeLeaderboard(session, src, timeframe)
    yield* capture.parsePages
  },

  /** Profile bundle: lifetime stats + the (memoized) trades crawl. The
   *  composite payload embeds the timeframe so parseProfile stays pure. */
  async getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe,
    _traderMeta: Record<string, unknown> | null | undefined,
    options: ProfileFetchOptions
  ): Promise<RawBundle> {
    const intent = requireProfileIntent(options)
    const tf = (timeframe === 0 ? 90 : timeframe) as RankingTimeframe
    const base = endpoint(src, 'history', `${API_BASE}/personal-trading-history`)
    const statsUrl = `${base}/${exchangeTraderId}/stats?chainId=${chainId(src)}`
    const stats = await fetchJson(session, statsUrl)
    const configuredMaxPages = Number(
      src.meta.profile_trades_max_pages ?? DEFAULT_PROFILE_TRADES_MAX_PAGES
    )
    const maxPages =
      intent === 'interactive_deferred'
        ? Math.min(configuredMaxPages, INTERACTIVE_PROFILE_TRADES_MAX_PAGES)
        : configuredMaxPages
    const trades = await getTrades(session, src, exchangeTraderId, maxPages)

    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: {
            stats,
            // Compatibility envelope for older RAW tooling. The canonical
            // parser ignores it and replays tradesSnapshot.rawPages instead.
            trades: {
              data: trades.snapshot.trades,
              truncated: !trades.snapshot.meta.complete,
            },
            timeframe: tf,
            profileFetchIntent: intent,
            tradesFetchState: trades.state,
            tradesFetchReason: trades.reason,
            tradesFetchMaxPages: maxPages,
            tradesSnapshot: trades.snapshot,
          },
          url: statsUrl,
          fetchedAt,
        },
      ],
      fetchedAt,
    }
  },

  async getPositions(): Promise<RawBundle> {
    throw new Error('[gtrade] positions surface not supported')
  },

  /**
   * Reuse the validated profile snapshot in the same session. Orders retain
   * exact upstream pages; position_history gets one composite snapshot so an
   * open/close pair split across page boundaries can be rebuilt atomically.
   */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null
  ): AsyncIterable<RawPage> {
    // position_history reuses the SAME trades-table pages — the parser regroups
    // them into closed positions (M3-3b); no separate endpoint exists.
    if (kind !== 'orders' && kind !== 'position_history') {
      throw new Error(`[gtrade] history surface ${kind} not supported`)
    }
    const base = endpoint(src, 'history', `${API_BASE}/personal-trading-history`)
    const maxPages = Number(
      src.meta.history_max_pages ??
        src.meta.profile_trades_max_pages ??
        DEFAULT_PROFILE_TRADES_MAX_PAGES
    )
    const outcome = await getTrades(session, src, exchangeTraderId, maxPages)
    const fetchedAt = new Date().toISOString()

    if (kind === 'position_history') {
      yield {
        pageIndex: 1,
        payload: {
          historyFetchState: outcome.state,
          historyFetchReason: outcome.reason,
          historyCursor: cursor,
          tradesSnapshot: outcome.snapshot,
        },
        url: outcome.snapshot.rawPages[0]?.url ?? `${base}/${exchangeTraderId}`,
        fetchedAt,
      }
      if (outcome.state === 'failed') {
        throw new Error(`[gtrade] position history fetch failed: ${outcome.reason}`)
      }
      if (!outcome.snapshot.meta.complete) {
        throw new Error(`[gtrade] position history incomplete: ${outcome.reason}`)
      }
      // A complete snapshot covers the whole 180-day horizon (or all of the
      // history), so a close whose open is still missing will never pair:
      // its open is older than the horizon or the indexer never recorded it
      // (#1355: 41 of 789 closes of one live wallet). Retrying cannot help, so
      // the paired positions are kept and the unpaired closes only counted.
      const unmatched = unmatchedGtradeCloseKeys(outcome.snapshot.trades, cursor)
      if (unmatched.length > 0) {
        console.warn(
          `[gtrade] position history for ${exchangeTraderId}: ${unmatched.length} close(s) without an opening event left out`
        )
      }
      return
    }

    for (const rawPage of outcome.snapshot.rawPages) {
      yield {
        pageIndex: rawPage.pageIndex,
        payload: rawPage.response,
        url: rawPage.url,
        fetchedAt,
      }
    }
    if (outcome.snapshot.rawPages.length === 0) {
      yield {
        pageIndex: 1,
        payload: {
          historyFetchState: outcome.state,
          historyFetchReason: outcome.reason,
          tradesSnapshot: outcome.snapshot,
        },
        url: `${base}/${exchangeTraderId}`,
        fetchedAt,
      }
    }
    if (outcome.state === 'failed') {
      throw new Error(`[gtrade] orders history fetch failed: ${outcome.reason}`)
    }
    // The newest pages are valid, but older trades in the 90-day window were not
    // fetched. Report it like every other capped source so Tier-B records the
    // truncation instead of the window silently looking complete.
    if (outcome.snapshot.meta.capHit && outcome.snapshot.rawPages.length > 0) {
      throw new HistoryPageCapReachedError(src.slug, 'orders', maxPages)
    }
  },

  parseLeaderboard: parseGtradeLeaderboardPage,
  parseProfile: parseGtradeProfile,
  parsePositions: parseGtradePositions,
  parseHistory: parseGtradeHistory,

  /**
   * Orders come from one frozen 90-day trades-table snapshot shared with the
   * profile and position-history paths (trades-fetch.ts). Its id cursor is
   * scoped to that snapshot, so a capped window is reported (and recorded as
   * truncated) but cannot be resumed backward. Transfers do not exist.
   */
  historyContinuation(
    _src: SourceRow,
    kind: ContinuableHistoryKind
  ): HistoryContinuationCapability {
    return kind === 'orders'
      ? { supported: false, reason: 'frozen_horizon_snapshot' }
      : { supported: false, reason: 'surface_not_exposed' }
  },
}

registerAdapter(gtradeAdapter)

export { gtradeAdapter }
