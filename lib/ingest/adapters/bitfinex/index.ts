/**
 * Bitfinex API-first adapter (spec §7 #26, §9 open item 5).
 *
 * PURE HTTP — no Playwright. The public rankings API beats the UI
 * (modeled on github.com/Buttaa/bfxleaderboardTracker, which reads
 * plu:1w:tGLOBAL:USD/hist and parses row[2]=username, row[6]=value):
 *
 *   GET api-pub.bitfinex.com/v2/rankings/{key}:{period}:tGLOBAL:USD/hist
 *       ?start&end&limit&sort=-1
 *
 * Key space (enumerated live 2026-06-12):
 *   plu_diff  unrealised-profit period delta  → THE board (window-PnL
 *             semantics, widest membership: 212 @1w / 211 @1M)
 *   plu / plr / vol                            → not captured (see below)
 *   Periods: 1w→7d, 1M→30d. NO 90d period exists. 3h exists but is
 *   sub-TF (and vol:3h serves stale 2021 data) — never requested.
 *
 * /hist without bounds returns HISTORICAL snapshots mixed (one per week for
 * 1w, per month for 1M). The attempt-bound capture therefore reads only the
 * latest snapshot: one discovery request (limit=1, sort=-1) names its
 * timestamp t, then the board request asks for [start=t, end=capture start]
 * (start=end is refused upstream with 10020; public probe 2026-11-30: the
 * window returns exactly that snapshot, 204 rows, ranks 1..204, 22 of them
 * anonymous "-"). A response holding only timestamp t over that window proves
 * no newer snapshot existed at capture start; a response short of the limit
 * proves the snapshot was read whole. BITFINEX_LEADERBOARD_EXHAUSTION
 * (ranked_snapshot) then proves the snapshot complete: one timestamp, ranks
 * exactly 1..N, no username twice, anonymous rows counted apart.
 *
 * The extras boards (plu/plr/vol, joined by username into the old composite
 * page) are separate snapshots with their own membership; they are not part
 * of this one-board capture, so leaderboard rows carry no volume.
 *
 * TIER-A-ONLY SOURCE: Bitfinex exposes no public per-username profile/
 * positions/history API keyed by leaderboard identity. The tracker's
 * "position inference" (profit moving with BTC price ⇒ long) is a
 * heuristic over snapshot deltas, not a data surface — documented here
 * and in sources.meta, deliberately NOT built (spec Phase 3 note).
 * Values are literal USD (currency='USD', spec §5.8).
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type { HistoryKind, RankingTimeframe, RawBundle, RawPage, SourceRow } from '../../core/types'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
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
import {
  BFX_ANONYMOUS_USERNAME,
  BFX_MTS,
  BFX_RANK,
  BFX_USERNAME,
  parseBitfinexHistory,
  parseBitfinexLeaderboardPage,
  parseBitfinexPositions,
  parseBitfinexProfile,
} from './parsers'

const RANKINGS_BASE = 'https://api-pub.bitfinex.com/v2/rankings'
const BOARD_KEY = 'plu_diff'
const DEFAULT_SYMBOL = 'tGLOBAL'
const DAY_MS = 86_400_000

/** Native period labels; 90d does not exist upstream (timeframes_native=[7,30]). */
const PERIOD: Partial<Record<RankingTimeframe, string>> = { 7: '1w', 30: '1M' }

/** Long-dead-board guard: origin refreshes weekly (1w) / monthly (1M);
 *  a latest snapshot older than ~2 windows + slack means the feed died —
 *  fail the crawl instead of republishing a corpse (vol:3h precedent:
 *  that key still serves April-2021 data). */
const MAX_SNAPSHOT_AGE_DAYS: Partial<Record<RankingTimeframe, number>> = { 7: 21, 30: 75 }

/**
 * sources.page_size the capture requires: the request limit, far above one
 * snapshot (~204 rows), so a whole snapshot is a short page.
 */
export const BITFINEX_LEADERBOARD_PAGE_SIZE = 2_500

/**
 * Reviewed exhaustion contract (registered in
 * arena.leaderboard_exhaustion_contracts for `bitfinex`): the payload is the
 * row array; a row is [mts, _, username, rank, _, _, value, ...]. Complete
 * when the rows are one snapshot ranked exactly 1..N, no username repeats,
 * the anonymous "-" rows are counted apart, the page is short of the limit
 * and a re-read returns the same rows.
 */
export const BITFINEX_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze({
  completeness_mode: 'exhausted' as const,
  list_path: [],
  row_key_path: [String(BFX_USERNAME)],
  end_signal: { kind: 'short_page' as const },
  board_version: { kind: 'first_page_reread' as const },
  max_duplicate_rows: 0,
  ranked_snapshot: {
    kind: 'contiguous_rank' as const,
    timestamp_path: [String(BFX_MTS)],
    rank_path: [String(BFX_RANK)],
    placeholder_keys: [BFX_ANONYMOUS_USERNAME],
  },
})

/**
 * The numeric capture binds every request to a 1-based page in its public
 * request, so the request carries `page=1`, which the endpoint ignores
 * (public probe 2026-11-30: identical bytes with and without it). Only page 1
 * is ever requested (safetyPageCap 1; the re-read asks for it again).
 */
const BOARD_PAGE_QUERY_KEY = 'page'

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

/** Paced plain-HTTP GET; 401/403/429 feed the gate's backoff. */
async function fetchJson(session: FetchSession, url: string): Promise<unknown> {
  return session.paced(async () => {
    const res = await fetch(url, { headers: { accept: 'application/json' } })
    if (isBlockedStatus(res.status)) throw new BlockedUpstreamError(res.status, url)
    if (!res.ok) throw new Error(`[bitfinex] HTTP ${res.status} from ${url}`)
    return res.json()
  })
}

function boardUrl(src: SourceRow, period: string): string {
  const base = endpoint(src, 'rankings', RANKINGS_BASE)
  const symbol = String(src.meta.symbol ?? DEFAULT_SYMBOL)
  return `${base}/${BOARD_KEY}:${period}:${symbol}:USD/hist`
}

/** The latest snapshot's timestamp: the first row of a newest-first read. */
async function latestSnapshotTimestamp(
  session: FetchSession,
  src: SourceRow,
  period: string
): Promise<number> {
  const url = `${boardUrl(src, period)}?limit=1&sort=-1`
  const payload = await fetchJson(session, url)
  const first = Array.isArray(payload) ? payload[0] : undefined
  const ts = Array.isArray(first) ? first[BFX_MTS] : undefined
  if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || ts < 1) {
    throw new Error(`[bitfinex] no ${BOARD_KEY}:${period} snapshot timestamp from ${url}`)
  }
  return ts
}

/** The whole response is the board: a JSON array of ranking-row arrays. */
function bitfinexBoardMeta(payload: unknown): NumericLeaderboardPageMeta {
  // An error answers ["error", code, message] with HTTP 500, or a 200 with a
  // non-row array; neither is a board.
  if (!Array.isArray(payload) || payload.some((row) => !Array.isArray(row))) {
    throw new TypeError('[bitfinex] rankings response must be a JSON array of row arrays')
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

async function captureBitfinexLeaderboard(
  session: FetchSession,
  src: SourceRow,
  timeframe: RankingTimeframe,
  options?: { signal?: AbortSignal }
): Promise<LeaderboardCapture> {
  options?.signal?.throwIfAborted()
  const period = PERIOD[timeframe]
  if (!period) throw new Error(`[bitfinex] no native period for ${timeframe}d`)
  if (src.page_size !== BITFINEX_LEADERBOARD_PAGE_SIZE) {
    throw new TypeError(
      `[bitfinex] leaderboard capture requires page_size ${BITFINEX_LEADERBOARD_PAGE_SIZE} (got ${src.page_size})`
    )
  }
  if (src.pagination_kind !== 'numeric') {
    throw new TypeError('[bitfinex] leaderboard capture requires numeric sources.pagination_kind')
  }
  if (src.meta.board_key !== undefined && src.meta.board_key !== BOARD_KEY) {
    throw new TypeError(`[bitfinex] leaderboard capture reads the ${BOARD_KEY} board only`)
  }

  // Both bounds are fixed before the board request, so the re-read asks for
  // exactly the same window.
  const captureStart = Date.now()
  const snapshotTs = await latestSnapshotTimestamp(session, src, period)
  options?.signal?.throwIfAborted()
  const maxAgeDays = Number(src.meta.max_snapshot_age_days) || MAX_SNAPSHOT_AGE_DAYS[timeframe]!
  const ageDays = (captureStart - snapshotTs) / DAY_MS
  if (ageDays > maxAgeDays) {
    throw new Error(
      `[bitfinex] stale ${BOARD_KEY}:${period} board — latest snapshot ` +
        `${new Date(snapshotTs).toISOString()} is ${ageDays.toFixed(1)}d old (max ${maxAgeDays}d)`
    )
  }
  const windowEnd = Math.max(captureStart, snapshotTs + 1)

  return captureNumericLeaderboard({
    session,
    fetcher: boardFetcher(options?.signal),
    signal: options?.signal,
    buildRequest: (pageIndex) => {
      const url = new URL(boardUrl(src, period))
      url.searchParams.set('start', String(snapshotTs))
      url.searchParams.set('end', String(windowEnd))
      url.searchParams.set('limit', String(BITFINEX_LEADERBOARD_PAGE_SIZE))
      url.searchParams.set('sort', '-1')
      url.searchParams.set(BOARD_PAGE_QUERY_KEY, String(pageIndex))
      return { url: url.href, method: 'GET', headers: { accept: 'application/json' } }
    },
    projectPublicRequest: allowlistedPublicRequest({
      query: ['start', 'end', 'limit', 'sort', BOARD_PAGE_QUERY_KEY],
    }),
    pageBinding: { location: 'query', key: BOARD_PAGE_QUERY_KEY },
    extractMeta: bitfinexBoardMeta,
    pageSize: BITFINEX_LEADERBOARD_PAGE_SIZE,
    safetyPageCap: 1,
    exhaustion: BITFINEX_LEADERBOARD_EXHAUSTION,
  })
}

const bitfinexAdapter: SourceAdapter = {
  slug: 'bitfinex',
  capabilities: {
    profile: false, // no public per-username API — Tier-A-only (see header)
    positions: false,
    positionHistory: false,
    orders: false,
    transfers: false,
    copiers: false, // not a copy-trading product
  },

  /** The latest plu_diff snapshot as one verbatim page, re-read once. */
  captureLeaderboard: captureBitfinexLeaderboard,

  /** Legacy stream view of the attempt-bound capture (one verbatim page). */
  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await captureBitfinexLeaderboard(session, src, timeframe)
    yield* capture.parsePages
  },

  async getProfile(): Promise<RawBundle> {
    throw new Error('[bitfinex] profile surface not supported (Tier-A-only source)')
  },

  async getPositions(): Promise<RawBundle> {
    throw new Error('[bitfinex] positions surface not supported')
  },

  async *getHistory(
    _session: FetchSession,
    _src: SourceRow,
    _exchangeTraderId: string,
    kind: HistoryKind
  ): AsyncIterable<RawPage> {
    throw new Error(`[bitfinex] history surface ${kind} not supported`)
  },

  parseLeaderboard: parseBitfinexLeaderboardPage,
  parseProfile: parseBitfinexProfile,
  parsePositions: parseBitfinexPositions,
  parseHistory: parseBitfinexHistory,
}

registerAdapter(bitfinexAdapter)

export { bitfinexAdapter }
