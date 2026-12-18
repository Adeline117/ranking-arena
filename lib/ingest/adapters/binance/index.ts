/**
 * Binance copy-trading adapter (spec §7 #1/#2, §11.1). ONE adapter serves
 * binance_futures + binance_spot via src.meta.boardKey (like bitget) — the
 * two boards are separate endpoint families with near-identical envelopes:
 *
 *   futures: /bapi/futures/v1/.../future/copy-trade/...
 *   spot:    /bapi/futures/v1/.../future/spot-copy-trade/...
 *
 * Region: the seed pinned fetch_region='vps_sg' (spec §4 assumed Binance is
 * blocked from the local host). A local read-only browser probe on 2026-11-18
 * reached both boards, so migration 20261117204948 moves both sources to
 * 'local'; openSession() follows src.fetch_region either way. The
 * bapi endpoints accept same-origin in-page fetches after one warm page
 * load (external replay was not validated — pageFetcher is the proven
 * path, verified 2026-06-11), so all calls go through pageFetcher.
 *
 * Leaderboard quirk (spec §7): the default Recommend view hides most
 * traders. The list endpoint equivalent of clicking "All Portfolios" +
 * unchecking Smart Filter is `useAiRecommended: false` + portfolioType
 * 'ALL' — total jumps 395 → ~9.8k (futures). No UI clicking needed.
 *
 * Identity: leadPortfolioId (profile URL is
 * /en/copy-trading/lead-details/{leadPortfolioId} — verified live).
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type {
  HistoryKind,
  ParseCtx,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../core/types'
import {
  CopierPageCapReachedError,
  HistoryPageCapReachedError,
  PositionHistoryPageCapReachedError,
} from '../../core/history-page-cap'
import {
  HISTORY_CONTINUATION_NOT_WIRED,
  type ContinuableHistoryKind,
  type HistoryContinuationCapability,
  type HistoryFetchOptions,
} from '../../core/history-continuation'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
import type { FetchSession } from '../../fetch/types'
import {
  captureNumericLeaderboard,
  pageFetcher,
  replayJson,
  replayPaged,
  type NumericLeaderboardPageMeta,
} from '../../fetch/capture'
import {
  BINANCE_LEADERBOARD_LIST_URLS,
  buildBinanceLeaderboardListBody,
  projectBinanceLeaderboardRequest,
} from '../../leaderboard-request-evidence'
import {
  parseBinanceHistory,
  parseBinanceLeaderboardPage,
  parseBinancePositions,
  parseBinanceProfile,
} from './parsers'
import {
  HISTORY_TERMINAL_CLAIM_CONTRACT,
  type HistoryTerminalClaim,
  type HistoryTerminalClaimReason,
} from '../../history-acquisition'
import {
  BINANCE_HISTORY_PAGE_ENVELOPE_CONTRACT,
  BINANCE_POSITION_HISTORY_URL,
} from './history-contract'
import type { LeaderboardExhaustionDeclaration } from '../../acquisition-exhaustion'
import { binancePositionHistoryTerminalVerifier } from './history-terminal'
import { BINANCE_PROFILE_PERFORMANCE_URLS } from './profile-capture-contract'

const BAPI = 'https://www.binance.com/bapi/futures/v1'
const FUT = `${BAPI}/friendly/future/copy-trade`
const FUT_PUB = `${BAPI}/public/future/copy-trade`
const SPOT = `${BAPI}/friendly/future/spot-copy-trade`
const SPOT_PUB = `${BAPI}/public/future/spot-copy-trade`

/**
 * Rows the futures copy-traders endpoint returns per page (observed 2026-12-18:
 * pageSize 50 yields 30 rows a page, offset still by 50). #1650.
 */
export const BINANCE_FUTURES_COPIER_PAGE_SIZE = 30

/** Per-board endpoint families (verified by live capture 2026-06-11). */
const ENDPOINTS: Record<string, Record<string, string>> = {
  futures: {
    list: BINANCE_LEADERBOARD_LIST_URLS.futures,
    detail: `${FUT}/lead-portfolio/detail`,
    performance: BINANCE_PROFILE_PERFORMANCE_URLS.futures,
    chart: `${FUT_PUB}/lead-portfolio/chart-data`,
    coinPreference: `${FUT_PUB}/lead-portfolio/performance/coin`,
    positions: `${FUT}/lead-data/positions`,
    positionHistory: BINANCE_POSITION_HISTORY_URL,
    orders: `${FUT}/lead-portfolio/order-history`,
    transfers: `${FUT}/lead-portfolio/transfer-history`,
    copiers: `${FUT}/lead-portfolio/copy-traders`,
  },
  spot: {
    list: BINANCE_LEADERBOARD_LIST_URLS.spot,
    detail: `${SPOT}/lead-portfolio/detail`,
    performance: BINANCE_PROFILE_PERFORMANCE_URLS.spot,
    chart: `${SPOT_PUB}/lead-portfolio/performance-chart-data`,
    coinPreference: `${SPOT}/lead-portfolio/coin-preference`,
    positions: `${SPOT}/lead-portfolio/get-active-holding-by-page`,
    orders: `${SPOT}/lead-portfolio/get-trade-history-by-page`,
    copiers: `${SPOT}/lead-portfolio/get-copy-trader-result-by-page`,
  },
}

const HEADERS = { 'content-type': 'application/json' }

type Dict = Record<string, unknown>

function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function terminalClaim(observations: HistoryTerminalClaim['observations']): HistoryTerminalClaim {
  return { contract: HISTORY_TERMINAL_CLAIM_CONTRACT, observations }
}

/**
 * Exhausted-completeness contract for binance_futures (registered in
 * arena.leaderboard_exhaustion_contracts). The board is live and large
 * (~13,000 traders, hundreds of pages): ranks and membership change while it
 * is paged, so a trader crossing the cursor is seen twice, another slides
 * past unseen, and data.total moves between pages. It therefore ends at its
 * short (or empty) final page, and the proof bounds how far it moved instead
 * of demanding a frozen snapshot: at most 1% of the last reported total, and
 * never more than 200 rows (1% of a 20,000-trader board).
 *
 * binance_spot stays in the total mode: at 100 rows per page it is read in
 * about 25 requests and its reported total is reached exactly on most
 * attempts, so it needs no allowance.
 */
export const BINANCE_FUTURES_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration =
  Object.freeze({
    completeness_mode: 'exhausted' as const,
    list_path: ['data', 'list'],
    row_key_path: ['leadPortfolioId'],
    end_signal: { kind: 'short_page' as const },
    board_version: {
      kind: 'reported_total_drift' as const,
      path: ['data', 'total'],
      max_drift_bps: 100,
    },
    max_duplicate_rows: 200,
  })

function boardKeyOf(src: SourceRow): string {
  return (src.meta.boardKey as string) ?? 'futures'
}

/** Endpoint lookup: src.meta.endpoints override → board family default. */
function endpoint(src: SourceRow, key: string): string {
  const overrides = (src.meta.endpoints ?? {}) as Record<string, string>
  const family = ENDPOINTS[boardKeyOf(src)] ?? ENDPOINTS.futures
  const url = overrides[key] ?? family[key]
  if (!url) throw new Error(`[binance] no "${key}" endpoint for board ${boardKeyOf(src)}`)
  return url
}

/** Canonical TF → Binance timeRange param (site offers 5; we take 3). */
function timeRangeOf(tf: RankingTimeframe): string {
  return `${tf}D`
}

/**
 * One warm page load establishes session cookies; everything after is
 * same-origin JSON replay (spec §2.2). The remote SG context is created
 * per session, so warm exactly once per FetchSession and keep page loads
 * minimal (bitget warmSession pattern).
 */
const warmedSessions = new WeakSet<FetchSession>()

async function warmSession(session: FetchSession, src: SourceRow): Promise<void> {
  if (warmedSessions.has(session)) return
  const page = await session.page()
  const url = src.leaderboard_url ?? 'https://www.binance.com/en/copy-trading'
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 })
  try {
    await page.waitForLoadState('networkidle', { timeout: 20_000 })
  } catch {
    // networkidle is best-effort — a busy page still yields valid cookies
  }
  // Park on a near-empty same-origin document: the copy-trading SPA keeps
  // websockets/charts/timers running, and holding it open for a multi-TF
  // crawl crashed the remote SG chromium mid-session ("Browser closed",
  // 2026-06-11). pageFetch only needs the binance.com origin + cookies —
  // robots.txt provides both at ~zero render cost (query-list POST and
  // performance GET both verified 000000 from this page).
  await page.goto('https://www.binance.com/robots.txt', {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  })
  warmedSessions.add(session)
}

/** Session-scoped detail cache — detail is TF-independent and Tier-B asks
 *  for the 3 TFs back to back (bitget cachedDetailV2 pattern). */
const detailCache = new WeakMap<FetchSession, Map<string, unknown>>()

async function cachedDetail(
  session: FetchSession,
  key: string,
  fetch: () => Promise<unknown>
): Promise<unknown> {
  let cache = detailCache.get(session)
  if (!cache) {
    cache = new Map()
    detailCache.set(session, cache)
  }
  if (cache.has(key)) return cache.get(key)
  const value = await fetch()
  // Bound memory on long sessions: keep only the most recent traders.
  if (cache.size > 50) cache.clear()
  cache.set(key, value)
  return value
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function configuredCallerPageCap(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const numeric = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value
  if (
    typeof numeric !== 'number' ||
    !Number.isSafeInteger(numeric) ||
    Object.is(numeric, -0) ||
    numeric < 1
  ) {
    throw new TypeError('[binance] meta.max_pages must be a positive safe integer')
  }
  return numeric
}

function binanceLeaderboardMeta(payload: unknown): NumericLeaderboardPageMeta {
  const envelope = recordOf(payload)
  if (envelope?.code !== '000000' || envelope.success !== true) {
    throw new TypeError('[binance] leaderboard response must declare code 000000 and success=true')
  }
  const data = recordOf(envelope.data)
  if (!data || !Array.isArray(data.list)) {
    throw new TypeError('[binance] leaderboard response must contain data.list')
  }
  const total = data.total
  if (total !== null && total !== undefined && typeof total !== 'number') {
    throw new TypeError('[binance] leaderboard data.total must be numeric when reported')
  }
  return {
    // Deliberately count the source collection before parser ID validation.
    rowCount: data.list.length,
    reportedPopulation: total ?? null,
    reportedPageCount: null,
    reportedCurrentPage: null,
    reportedPageSize: null,
  }
}

export { projectBinanceLeaderboardRequest } from '../../leaderboard-request-evidence'

const binanceAdapter: SourceAdapter = {
  slug: 'binance',
  capabilities: {
    profile: true,
    positions: true, // futures lead-data/positions; spot active holdings
    positionHistory: true, // futures only (dual sort OPENING+CLOSING)
    orders: true, // futures Latest Records; spot trade history (fills)
    transfers: true, // futures only
    copiers: true, // both boards (PII rules apply downstream)
  },

  historyTerminalVerifier(src, kind) {
    return src.slug === 'binance_futures' &&
      src.product_type === 'futures' &&
      boardKeyOf(src) === 'futures' &&
      kind === 'position_history' &&
      endpoint(src, 'positionHistory') === BINANCE_POSITION_HISTORY_URL
      ? binancePositionHistoryTerminalVerifier
      : null
  },

  async captureLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe,
    options?: { signal?: AbortSignal }
  ) {
    const listUrl = endpoint(src, 'list')
    const pageSize = src.page_size ?? 20
    const callerPageCap = configuredCallerPageCap(src.meta.max_pages)
    options?.signal?.throwIfAborted()
    await warmSession(session, src)
    options?.signal?.throwIfAborted()

    return captureNumericLeaderboard({
      session,
      fetcher: pageFetcher(session),
      buildRequest: (pageIndex) => ({
        url: listUrl,
        method: 'POST',
        headers: HEADERS,
        body: buildBinanceLeaderboardListBody(pageIndex, pageSize, timeframe),
      }),
      projectPublicRequest: projectBinanceLeaderboardRequest,
      pageBinding: { location: 'body', path: ['pageNumber'] },
      extractMeta: binanceLeaderboardMeta,
      pageSize,
      callerPageCap,
      signal: options?.signal,
      exhaustion: boardKeyOf(src) === 'futures' ? BINANCE_FUTURES_LEADERBOARD_EXHAUSTION : null,
    })
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const listUrl = endpoint(src, 'list')
    const pageSize = src.page_size ?? 20
    // Validation knob: src.meta.max_pages caps the crawl (smoke runs).
    // Early generator return — replayPaged never sees a truncation, so its
    // completeness assertion stays scoped to real crawls.
    const maxPages = Number(src.meta.max_pages) || null

    let pagesYielded = 0
    for await (const page of replayPaged({
      session,
      fetcher,
      buildRequest: (pageIndex) => ({
        url: listUrl,
        method: 'POST',
        headers: HEADERS,
        body: buildBinanceLeaderboardListBody(pageIndex, pageSize, timeframe),
      }),
      extractMeta: (payload) => {
        const parsed = parseBinanceLeaderboardPage(payload, dummyCtx(src))
        return { rowCount: parsed.rows.length, reportedTotal: parsed.reportedTotal }
      },
      pageSize,
    })) {
      yield page
      if (maxPages !== null && ++pagesYielded >= maxPages) return
    }
  },

  /**
   * Profile bundle per TF (spec §11.1): detail (TF-independent, cached per
   * session+trader) + performance + ROI/PNL chart series + Asset
   * Preferences donut. parseBinanceProfile consumes the wrapper verbatim.
   */
  async getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe
  ): Promise<RawBundle> {
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const tf = (timeframe === 0 ? 90 : timeframe) as RankingTimeframe
    const timeRange = timeRangeOf(tf)
    const pid = encodeURIComponent(exchangeTraderId)

    const detail = await cachedDetail(session, exchangeTraderId, () =>
      replayJson(session, fetcher, {
        url: `${endpoint(src, 'detail')}?portfolioId=${pid}`,
        method: 'GET',
        headers: HEADERS,
      })
    )
    // The page url is this request, so the profile capture manifest binds the
    // trader and window it was fetched for (profile-capture-contract.ts).
    const performanceUrl = `${endpoint(src, 'performance')}?portfolioId=${pid}&timeRange=${timeRange}`
    const performance = await replayJson(session, fetcher, {
      url: performanceUrl,
      method: 'GET',
      headers: HEADERS,
    })
    const chartRoi = await replayJson(session, fetcher, {
      url: `${endpoint(src, 'chart')}?dataType=ROI&portfolioId=${pid}&timeRange=${timeRange}`,
      method: 'GET',
      headers: HEADERS,
    })
    const chartPnl = await replayJson(session, fetcher, {
      url: `${endpoint(src, 'chart')}?dataType=PNL&portfolioId=${pid}&timeRange=${timeRange}`,
      method: 'GET',
      headers: HEADERS,
    })
    const coinPreference = await replayJson(session, fetcher, {
      url: `${endpoint(src, 'coinPreference')}?portfolioId=${pid}&timeRange=${timeRange}`,
      method: 'GET',
      headers: HEADERS,
    })

    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: { detail, performance, chartRoi, chartPnl, coinPreference, timeframe: tf },
          url: performanceUrl,
          fetchedAt,
        },
      ],
      fetchedAt,
    }
  },

  async getPositions(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string
  ): Promise<RawBundle> {
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const url = endpoint(src, 'positions')
    const payload =
      boardKeyOf(src) === 'spot'
        ? // spot: paginated holdings — one 100-row page covers real books
          // (the live max seen is ~dozens of assets)
          await replayJson(session, fetcher, {
            url,
            method: 'POST',
            headers: HEADERS,
            body: {
              pageNumber: 1,
              pageSize: 100,
              portfolioId: exchangeTraderId,
              hideSmallAsset: false,
              hideOfflineAsset: false,
            },
          })
        : // futures: positionRisk-style array over EVERY symbol (zero rows
          // are placeholders — the parser filters them)
          await replayJson(session, fetcher, {
            url: `${url}?portfolioId=${encodeURIComponent(exchangeTraderId)}`,
            method: 'GET',
            headers: HEADERS,
          })
    const fetchedAt = new Date().toISOString()
    return { pages: [{ pageIndex: 1, payload, url, fetchedAt }], fetchedAt }
  },

  /**
   * Incremental history pages, newest→oldest (spec §2.3). RAW pages are
   * wrapped { portfolioId, sort, response } so dedupe hashes can include
   * the portfolio id (see parsers.ts).
   *
   * Board coverage differs: spot exposes only orders (fills) + copiers —
   * unsupported kinds yield nothing so Tier-B skips them silently.
   *
   *   position_history (futures): sort=CLOSING is monotonic in closeTime →
   *     cursor-stop works; on FIRST sight (cursor null) the OPENING sort is
   *     also crawled (spec §11.1 dual-sort) and dedupe collapses overlap.
   *   orders (futures): requires a real startTime/endTime window (-1 is
   *     rejected on external construction — verified); window = cursor (or
   *     meta.orders_backfill_days, default 90) → now.
   *   copiers: snapshot table, always crawled in full up to
   *     meta.copier_max_pages (futures default 17 → 510 copiers at 30/page,
   *     the endpoint's page cap; spot default 10 → 500 at 50/page).
   */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null,
    _traderMeta?: Record<string, unknown> | null,
    options?: HistoryFetchOptions
  ): AsyncGenerator<RawPage, HistoryTerminalClaim | undefined, void> {
    const board = boardKeyOf(src)
    const supported =
      board === 'spot'
        ? kind === 'orders' || kind === 'copiers'
        : kind === 'position_history' ||
          kind === 'orders' ||
          kind === 'transfers' ||
          kind === 'copiers'
    if (!supported) return undefined
    const continuation = options?.continuation
    if (continuation !== undefined) {
      const capability =
        kind === 'orders' || kind === 'transfers'
          ? binanceHistoryContinuation(src, kind)
          : HISTORY_CONTINUATION_NOT_WIRED
      if (!capability.supported || capability.mode !== continuation.mode) {
        throw new Error(`[binance] ${kind} continuation mode ${continuation.mode} not supported`)
      }
    }
    // Backward continuation (#440) by page number: same budget, below the cut.
    const startPage = continuation?.mode === 'page_offset' ? continuation.startPage : 1

    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const maxPages = Number(src.meta.history_max_pages ?? 25) || 25
    // A backward continuation never cursor-stops: it walks below the cut.
    const cursorMs = cursor && continuation === undefined ? Date.parse(cursor) : NaN
    let captureOrdinal = 0

    const fetchPage = async (url: string, body: Record<string, unknown>): Promise<unknown> =>
      replayJson(session, fetcher, { url, method: 'POST', headers: HEADERS, body })

    /** Page through one POST list endpoint newest→oldest; stop on cursor
     *  overlap via tsOf, short page, or page budget. */
    async function* paged(
      url: string,
      bodyOf: (pageNo: number) => Record<string, unknown>,
      opts: {
        segmentId: string
        sort?: string
        pageSize: number
        pages: number
        /** First page number to request (backward continuation). */
        startPage?: number
        allowShortPage: boolean
        tsOf?: (row: Record<string, unknown>) => number | null
      }
    ): AsyncGenerator<
      RawPage,
      { segment_id: string; reason: HistoryTerminalClaimReason; page_ordinal: number },
      void
    > {
      let rowsSeen = 0
      let reportedTotal: number | null | undefined
      const firstPage = opts.startPage ?? 1
      const lastPage = firstPage + opts.pages - 1
      for (let pageNo = firstPage; pageNo <= lastPage; pageNo++) {
        const request = bodyOf(pageNo)
        const response = await fetchPage(url, request)
        captureOrdinal += 1

        yield {
          pageIndex: pageNo,
          payload: {
            contract: BINANCE_HISTORY_PAGE_ENVELOPE_CONTRACT,
            portfolioId: exchangeTraderId,
            sort: opts.sort ?? null,
            request,
            response,
          },
          url,
          fetchedAt: new Date().toISOString(),
        }

        if (
          !isRecord(response) ||
          response.code !== '000000' ||
          response.success !== true ||
          !isRecord(response.data)
        ) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} returned an invalid API envelope`)
        }
        const data = response.data
        const rawRows = data.list
        if (!Array.isArray(rawRows) || !rawRows.every(isRecord)) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} returned an invalid API envelope`)
        }
        const rows = rawRows.filter(isRecord)
        if (rows.length > opts.pageSize) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} exceeded its requested page size`)
        }
        const pageTotal =
          data.total === null || data.total === undefined
            ? null
            : Number.isSafeInteger(data.total) && Number(data.total) >= 0
              ? Number(data.total)
              : Number.NaN
        if (Number.isNaN(pageTotal)) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} returned an invalid total`)
        }
        if (reportedTotal === undefined) reportedTotal = pageTotal
        else if (reportedTotal !== pageTotal) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} changed total during pagination`)
        }

        // reportedTotal counts the whole stream from page 1; a continuation
        // starting at page N has already "seen" the rows of pages 1..N-1.
        if (rowsSeen === 0 && firstPage > 1) rowsSeen = (firstPage - 1) * opts.pageSize
        rowsSeen += rows.length
        if (reportedTotal !== null && rowsSeen > reportedTotal) {
          throw new Error(`[binance] ${kind} ${opts.segmentId} exceeded its reported total`)
        }
        if (reportedTotal !== null && rowsSeen === reportedTotal) {
          return {
            segment_id: opts.segmentId,
            reason: 'reported_end',
            page_ordinal: captureOrdinal,
          }
        }
        // Copiers: the endpoint offsets each page by the requested size, so a
        // short non-empty page before the reported total means the server
        // capped the page and the next request would skip rows (#1650). Other
        // kinds keep tolerating short pages (their offsets follow the rows
        // actually served).
        if (
          kind === 'copiers' &&
          reportedTotal !== null &&
          rows.length > 0 &&
          rows.length < opts.pageSize
        ) {
          throw new Error(
            `[binance] ${kind} ${opts.segmentId} page capped at ${rows.length} rows ` +
              `(requested ${opts.pageSize}) before its reported total`
          )
        }
        if (rows.length === 0) {
          if (reportedTotal !== null) {
            throw new Error(`[binance] ${kind} ${opts.segmentId} ended before its reported total`)
          }
          return {
            segment_id: opts.segmentId,
            reason: 'empty_page',
            page_ordinal: captureOrdinal,
          }
        }
        if (reportedTotal === null && rows.length < opts.pageSize && opts.allowShortPage) {
          return {
            segment_id: opts.segmentId,
            reason: 'short_page',
            page_ordinal: captureOrdinal,
          }
        }
        if (opts.tsOf && Number.isFinite(cursorMs)) {
          const ts = rows.map(opts.tsOf).filter((t): t is number => Number.isFinite(t as number))
          // Overlap reached: this page already dips into stored history.
          if (ts.length > 0 && Math.min(...ts) <= cursorMs) {
            return {
              segment_id: opts.segmentId,
              reason: 'cursor_overlap',
              page_ordinal: captureOrdinal,
            }
          }
        }
      }
      if (kind === 'orders' || kind === 'transfers') {
        // Typed so Tier-B publishes the captured newest pages and records the
        // truncation instead of failing the whole trader every cycle.
        throw new HistoryPageCapReachedError(src.slug, kind, opts.pages, lastPage + 1)
      }
      if (kind === 'copiers') {
        // Typed so Tier-B keeps the last complete snapshot and records
        // copiers_truncated, like every other copier source.
        throw new CopierPageCapReachedError(src.slug, opts.pages)
      }
      if (kind === 'position_history') {
        throw new PositionHistoryPageCapReachedError(src.slug, opts.pages)
      }
      throw new Error(
        `[binance] ${kind} ${opts.sort ?? 'default'} reached page cap ${opts.pages} without terminal proof`
      )
    }

    if (kind === 'position_history') {
      const url = endpoint(src, 'positionHistory')
      const tsOf = (r: Record<string, unknown>) =>
        Number.isFinite(Number(r.closed)) ? Number(r.closed) : null
      const closingTerminal = yield* paged(
        url,
        (pageNo) => ({
          pageNumber: pageNo,
          pageSize: 50,
          portfolioId: exchangeTraderId,
          sort: 'CLOSING',
        }),
        {
          segmentId: 'closing',
          sort: 'CLOSING',
          pageSize: 50,
          pages: maxPages,
          allowShortPage: false,
          tsOf,
        }
      )
      if (cursor === null) {
        // First-sight backfill: the OPENING view can surface long-lived
        // positions the CLOSING page budget missed (dedupe collapses dupes).
        const openingTerminal = yield* paged(
          url,
          (pageNo) => ({
            pageNumber: pageNo,
            pageSize: 50,
            portfolioId: exchangeTraderId,
            sort: 'OPENING',
          }),
          {
            segmentId: 'opening',
            sort: 'OPENING',
            pageSize: 50,
            pages: maxPages,
            allowShortPage: false,
          }
        )
        return terminalClaim([closingTerminal, openingTerminal])
      }
      return terminalClaim([closingTerminal])
    }

    if (kind === 'orders') {
      if (board === 'spot') {
        const terminal = yield* paged(
          endpoint(src, 'orders'),
          (pageNo) => ({ pageNumber: pageNo, pageSize: 50, portfolioId: exchangeTraderId }),
          {
            segmentId: 'default',
            pageSize: 50,
            pages: maxPages,
            startPage,
            allowShortPage: true,
            tsOf: (r) => (Number.isFinite(Number(r.time)) ? Number(r.time) : null),
          }
        )
        return terminalClaim([terminal])
      }
      const backfillDays = Number(src.meta.orders_backfill_days ?? 90) || 90
      const now = Date.now()
      // Backward continuation (#440) moves the window's upper bound below the
      // oldest captured order; the lower bound stays the declared backfill
      // horizon, so a window that has closed means the scope is exhausted.
      const endTime = continuation?.mode === 'end_time' ? continuation.endTimeMs : now
      const startTime =
        continuation === undefined && Number.isFinite(cursorMs)
          ? cursorMs
          : now - backfillDays * 86_400_000
      if (continuation !== undefined && endTime <= startTime) return undefined
      const terminal = yield* paged(
        endpoint(src, 'orders'),
        (pageNo) => ({
          pageNumber: pageNo,
          pageSize: 50,
          portfolioId: exchangeTraderId,
          startTime,
          endTime,
        }),
        {
          segmentId: 'default',
          pageSize: 50,
          pages: maxPages,
          allowShortPage: true,
          tsOf: (r) => (Number.isFinite(Number(r.orderTime)) ? Number(r.orderTime) : null),
        }
      )
      return terminalClaim([terminal])
    }

    if (kind === 'transfers') {
      const terminal = yield* paged(
        endpoint(src, 'transfers'),
        (pageNo) => ({ pageNumber: pageNo, pageSize: 50, portfolioId: exchangeTraderId }),
        {
          segmentId: 'default',
          pageSize: 50,
          pages: maxPages,
          startPage,
          allowShortPage: true,
          tsOf: (r) => (Number.isFinite(Number(r.time)) ? Number(r.time) : null),
        }
      )
      return terminalClaim([terminal])
    }

    // copiers: live snapshot, no cursor — full crawl, page budget capped.
    // The futures copy-traders endpoint returns at most 30 rows per page but
    // still positions each page at (pageNumber - 1) * pageSize, so asking for
    // 50 silently drops 20 copiers a page (#1650). Spot returns 50 per page.
    const copierPageSize = board === 'spot' ? 50 : BINANCE_FUTURES_COPIER_PAGE_SIZE
    const defaultCopierPages = board === 'spot' ? 10 : 17
    const copierPages =
      Number(src.meta.copier_max_pages ?? defaultCopierPages) || defaultCopierPages
    const terminal = yield* paged(
      endpoint(src, 'copiers'),
      (pageNo) => ({ pageNumber: pageNo, pageSize: copierPageSize, portfolioId: exchangeTraderId }),
      {
        segmentId: 'default',
        pageSize: copierPageSize,
        pages: copierPages,
        allowShortPage: true,
      }
    )
    return terminalClaim([terminal])
  },

  parseLeaderboard: parseBinanceLeaderboardPage,
  parseProfile: parseBinanceProfile,
  parsePositions: parseBinancePositions,
  parseHistory: parseBinanceHistory,
  historyContinuation: binanceHistoryContinuation,
}

/**
 * Futures orders take a startTime/endTime window (resume below the oldest
 * captured orderTime); spot orders and futures transfers page by number.
 * Spot exposes no transfers surface.
 */
function binanceHistoryContinuation(
  src: SourceRow,
  kind: ContinuableHistoryKind
): HistoryContinuationCapability {
  const board = boardKeyOf(src)
  if (kind === 'orders') {
    return { supported: true, mode: board === 'spot' ? 'page_offset' : 'end_time' }
  }
  return board === 'spot'
    ? { supported: false, reason: 'surface_not_exposed' }
    : { supported: true, mode: 'page_offset' }
}

/** Parse-time ctx for extractMeta inside the replay loop (counts only). */
function dummyCtx(src: SourceRow): ParseCtx {
  return {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: new Date().toISOString(),
    meta: src.meta,
  }
}

registerAdapter(binanceAdapter)

export { binanceAdapter }
