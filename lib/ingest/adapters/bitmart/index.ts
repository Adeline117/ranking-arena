/**
 * BitMart AIHub copy-trading adapter (spec §7 #36 / §11.21).
 * Board URL: https://www.bitmart.com/en-US/ai/copy-trading
 * Profile URL: /en-US/ai/copy-trading/master-detail/{uuid}
 *
 * FETCH MODEL: fetch_region MUST be vps_sg — www.bitmart.com serves an
 * interactive Cloudflare Turnstile to this Mac Mini's IP (HTML and gw-api
 * alike, verified 2026-06-12) but the SG VPS egress passes clean. The
 * gw-api accepts plain APIRequestContext replay with NO cookies as long as
 * every request carries `x-bm-contract: 2` (the V2 selector — without it
 * the gateway answers "Futures V1 has been deprecated").
 *
 * Endpoints (base www.bitmart.com/gw-api/contract-tiger/forward/v1/ifcontract):
 *   list:      GET copytrade-streamer/master/master-ranking?page&size&order=5
 *              &window_type={2|3|4}&comment_switch=true&chart_switch=false
 *              &master_type=1  — window_type 1=24H 2=7D 3=1M 4=3M. All three
 *              ranking windows are native boards (SG probe 2026-11-30, #712:
 *              window_type=4 answers 90-day values distinct from 7D/30D).
 *              `total` includes hidden masters: pages are post-filtered, so
 *              the capture reads ceil(total/size) pages plus one empty page
 *              (see BITMART_LEADERBOARD_EXHAUSTION).
 *   profile:   copytrade-entry/master/getByUUID + copytrade-streamer/
 *              {master/key-metric, master/aum/info, sheet, chart,
 *               asset-preferences, master/radar/chart}
 *   positions: GET copytrade-streamer/position/list?uuid&page&size
 *   history:   GET copytrade-streamer/position/history/list (+ order/
 *              history/list, master/transferRecord)
 *
 * The weekly Master ROI Arena (arena/available-weeks + arena/roi-ranking,
 * spec §11.21) used to ride on the legacy 7d crawl and write
 * sources.meta.weekly_arena_latest mid-crawl. An attempt-bound capture only
 * records the board it reads, so that write is no longer made here (#712).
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
import { HistoryPageCapReachedError } from '../../core/history-page-cap'
import type {
  HistoryContinuationCapability,
  HistoryFetchOptions,
} from '../../core/history-continuation'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
import type { FetchSession } from '../../fetch/types'
import {
  apiFetcher,
  replayJson,
  type JsonFetcher,
  type NumericLeaderboardPageMeta,
} from '../../fetch/capture'
import { captureReplayLeaderboard } from '../../fetch/replay-capture'
import type { LeaderboardExhaustionDeclaration } from '../../acquisition-exhaustion'
import {
  parseBitmartHistory,
  parseBitmartLeaderboardPage,
  parseBitmartPositions,
  parseBitmartProfile,
} from './parsers'
import { fetchPositionPages } from '../../core/position-snapshot'

const BASE = 'https://www.bitmart.com/gw-api/contract-tiger/forward/v1/ifcontract'
const STREAMER = `${BASE}/copytrade-streamer`

/** x-bm-contract: 2 is MANDATORY (V2 gateway selector — see header). */
const HEADERS = {
  accept: 'application/json',
  'x-bm-contract': '2',
  'x-bm-client': 'WEB',
  'x-bm-local': 'en_US',
  'x-bm-timezone': 'UTC',
  'x-bm-timezone-offset': '0',
}

/** Board windows: 1=24H (ignored), 2=7D, 3=1M, 4=3M — all native. */
const BOARD_WINDOW: Record<RankingTimeframe, number> = { 7: 2, 30: 3, 90: 4 }
/** chart / asset-preferences / sheet window enum: 2=7D, 3=1M, 4=3M. */
const PROFILE_WINDOW: Record<number, number> = { 7: 2, 30: 3, 90: 4 }

/**
 * The page size the SG probe read the board with (2026-11-30, #712); the
 * page count is derived from it, so the adapter refuses any other value.
 */
export const BITMART_LEADERBOARD_PAGE_SIZE = 20
/**
 * A board total far above any observed one (98 on 2026-11-30, 123 in June):
 * a larger total would page through hundreds of empty pages, so it is an
 * upstream error, not a board.
 */
const MAX_BOARD_TOTAL = 1_000

/**
 * Exhausted-completeness contract for bitmart_futures (registered in
 * arena.leaderboard_exhaustion_contracts). data.total counts every master,
 * hidden ones included, and the server drops hidden masters after paging
 * (SG probe: total 98, pages 1..5 held 9/7/2/1/2 = 21 visible rows), so the
 * total is not the population and a short page is not the end. The page
 * count follows from the total: pages 1..ceil(total/20) are read, page
 * ceil(total/20)+1 must be empty, and page one is re-read after the last page.
 */
export const BITMART_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze({
  completeness_mode: 'exhausted' as const,
  list_path: ['data', 'list'],
  row_key_path: ['uuid'],
  end_signal: { kind: 'reported_total_pages' as const, path: ['data', 'total'] },
  board_version: { kind: 'first_page_reread' as const },
  max_duplicate_rows: 0,
})

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

/** The `data` object of a positions envelope, if any. */
function bitmartData(payload: unknown): Record<string, unknown> | null {
  const d = (payload as Record<string, unknown> | null)?.data
  return d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : null
}

async function bitmartFetcher(session: FetchSession): Promise<JsonFetcher> {
  return apiFetcher(await session.api())
}

/**
 * Upstream page meta. Anything but a success envelope with a data.list row
 * array (an anti-bot page, a gateway error) is an upstream error, never an
 * empty page. data.total is the end signal, not a population: it counts the
 * hidden masters too.
 */
function bitmartLeaderboardMeta(payload: unknown, pageSize: number): NumericLeaderboardPageMeta {
  const root = payload as { errno?: unknown; success?: unknown } | null
  if (root?.success !== true || root?.errno !== 'OK') {
    throw new TypeError(
      `[bitmart] leaderboard response errno=${JSON.stringify(root?.errno)} is not a success answer`
    )
  }
  const data = bitmartData(payload)
  if (!data || !Array.isArray(data.list)) {
    throw new TypeError('[bitmart] leaderboard response must contain data.list')
  }
  if (data.list.length > pageSize) {
    throw new TypeError('[bitmart] leaderboard page holds more rows than the page size')
  }
  const total = typeof data.total === 'string' ? Number(data.total) : data.total
  if (typeof total === 'number' && total > MAX_BOARD_TOTAL) {
    throw new TypeError(`[bitmart] leaderboard data.total must be at most ${MAX_BOARD_TOTAL}`)
  }
  return {
    rowCount: data.list.length,
    reportedPopulation: null,
    reportedPageCount: null,
    reportedCurrentPage: null,
    reportedPageSize: null,
  }
}

const bitmartAdapter: SourceAdapter = {
  slug: 'bitmart',
  capabilities: {
    profile: true,
    positions: true, // GET position/list
    positionHistory: true, // GET position/history/list
    orders: true, // GET order/history/list
    transfers: true, // GET master/transferRecord
    copiers: false, // follower list is auth-only ("Forbidden|empty token")
  },

  /**
   * One capture per window (7D window_type=2 / 30D 3 / 90D 4): pages
   * 1..ceil(total/size), then the empty page after them, then page one again.
   * Each RAW page is the upstream response verbatim.
   */
  async captureLeaderboard(session, src, timeframe, options) {
    const windowType = BOARD_WINDOW[timeframe]
    if (windowType === undefined) {
      throw new Error(`[bitmart] no ${String(timeframe)}d board`)
    }
    const pageSize = src.page_size
    if (pageSize !== BITMART_LEADERBOARD_PAGE_SIZE) {
      throw new TypeError(
        `[bitmart] source page_size must be ${BITMART_LEADERBOARD_PAGE_SIZE} (the probed page size)`
      )
    }
    options?.signal?.throwIfAborted()
    const fetcher = await bitmartFetcher(session)
    const listUrl = endpoint(src, 'list', `${STREAMER}/master/master-ranking`)
    const order = Number(src.meta.list_order) || 5 // site default sort
    return captureReplayLeaderboard(
      { session, fetcher, src, label: 'bitmart', signal: options?.signal },
      {
        buildRequest: (pageIndex) => ({
          url:
            `${listUrl}?page=${pageIndex}&size=${pageSize}&order=${order}` +
            `&window_type=${windowType}&comment_switch=true&chart_switch=false&master_type=1`,
          method: 'GET',
          headers: HEADERS,
        }),
        publicRequest: {
          query: [
            'page',
            'size',
            'order',
            'window_type',
            'comment_switch',
            'chart_switch',
            'master_type',
          ],
        },
        pageBinding: { location: 'query', key: 'page' },
        extractMeta: (payload) => bitmartLeaderboardMeta(payload, pageSize),
        pageSize,
        exhaustion: BITMART_LEADERBOARD_EXHAUSTION,
      }
    )
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await bitmartAdapter.captureLeaderboard!(session, src, timeframe)
    yield* capture.parsePages
  },

  /**
   * Profile bundle per TF (7 replayed requests): identity + key metrics
   * (Latest NAV!) + AUM/copiers + Master Performance sheet + daily ROI/PnL
   * chart + asset-preference donut + rank rings.
   */
  async getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe
  ): Promise<RawBundle> {
    const fetcher = await bitmartFetcher(session)
    const tf = (timeframe === 0 ? 90 : timeframe) as RankingTimeframe
    const windowType = PROFILE_WINDOW[tf]
    const uuid = encodeURIComponent(exchangeTraderId)
    const get = (url: string) =>
      replayJson(session, fetcher, { url, method: 'GET', headers: HEADERS })

    const getByUuid = await get(
      `${endpoint(src, 'getByUuid', `${BASE}/copytrade-entry/master/getByUUID`)}?uuid=${uuid}`
    )
    const keyMetric = await get(
      `${endpoint(src, 'keyMetric', `${STREAMER}/master/key-metric`)}?uuid=${uuid}`
    )
    const aumInfo = await get(
      `${endpoint(src, 'aumInfo', `${STREAMER}/master/aum/info`)}?uuid=${uuid}`
    )
    const sheet = await get(`${endpoint(src, 'sheet', `${STREAMER}/sheet`)}?uuid=${uuid}`)
    const chart = await get(
      `${endpoint(src, 'chart', `${STREAMER}/chart`)}?uuid=${uuid}&window_type=${windowType}`
    )
    const assetPreferences = await get(
      `${endpoint(src, 'assetPreferences', `${STREAMER}/asset-preferences`)}?uuid=${uuid}&window_type=${windowType}`
    )
    const radar = await get(
      `${endpoint(src, 'radar', `${STREAMER}/master/radar/chart`)}?uuid=${uuid}`
    )

    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: {
            getByUuid,
            keyMetric,
            aumInfo,
            sheet,
            chart,
            assetPreferences,
            radar,
            timeframe: tf,
          },
          url: `${STREAMER}/sheet`,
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
    const base =
      endpoint(src, 'positions', `${STREAMER}/position/list`) +
      `?uuid=${encodeURIComponent(exchangeTraderId)}`
    const fetcher = await bitmartFetcher(session)
    const fetchedAt = new Date().toISOString()
    // data = { list, total }; a book larger than the budget fails closed.
    const pages = await fetchPositionPages({
      source: 'bitmart',
      pageSize: 100,
      maxPages: Number(src.meta.positions_max_pages ?? 10) || 10,
      fetchPage: async (pageNo) => {
        const url = `${base}&page=${pageNo}&size=100`
        return {
          url,
          payload: await replayJson(session, fetcher, { url, method: 'GET', headers: HEADERS }),
        }
      },
      rowsOf: (payload) => {
        const list = bitmartData(payload)?.list
        return Array.isArray(list) ? list.length : 0
      },
      totalOf: (payload) => {
        const total = Number(bitmartData(payload)?.total)
        return Number.isSafeInteger(total) && total >= 0 ? total : null
      },
    })
    return { pages, fetchedAt }
  },

  /**
   * position_history / orders / transfers: newest-first numeric pages; stop
   * on empty/short page, on cursor overlap or at the safety cap.
   */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null,
    _traderMeta?: Record<string, unknown> | null,
    options?: HistoryFetchOptions
  ): AsyncIterable<RawPage> {
    if (kind === 'copiers') {
      throw new Error(`[bitmart] history surface ${kind} not supported (auth-only)`)
    }
    const continuation = options?.continuation
    if (continuation !== undefined && continuation.mode !== 'page_offset') {
      throw new Error(`[bitmart] ${kind} continuation mode ${continuation.mode} not supported`)
    }
    // A backward continuation (#440) starts below a page-cap truncation and
    // spends the same per-run budget from there; it never cursor-stops.
    const startPage = continuation?.startPage ?? 1
    const fetcher = await bitmartFetcher(session)
    const ctx = dummyCtx(src)
    const uuid = encodeURIComponent(exchangeTraderId)
    const limit = 20
    const urls: Record<Exclude<HistoryKind, 'copiers'>, string> = {
      position_history: endpoint(src, 'positionHistory', `${STREAMER}/position/history/list`),
      orders: endpoint(src, 'orders', `${STREAMER}/order/history/list`),
      transfers: endpoint(src, 'transfers', `${STREAMER}/master/transferRecord`),
    }
    const url = urls[kind]
    const maxPages = Number(src.meta.history_max_pages) || 20

    const lastPage = startPage + maxPages - 1
    for (let pageIndex = startPage; pageIndex <= lastPage; pageIndex++) {
      const payload = await replayJson(session, fetcher, {
        url: `${url}?uuid=${uuid}&page=${pageIndex}&size=${limit}`,
        method: 'GET',
        headers: HEADERS,
      })
      const rows = parseBitmartHistory(payload, kind, ctx)
      if (rows.length === 0) return
      yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
      if (rows.length < limit) return // last (short) page
      if (cursor !== null && continuation === undefined) {
        const oldest = rows[rows.length - 1]
        const oldestTs =
          oldest.kind === 'position_history' ? oldest.closedAt : 'ts' in oldest ? oldest.ts : null
        if (oldestTs && oldestTs <= cursor) return // overlap reached
      }
    }
    // Every page was full and no overlap was reached: older rows exist beyond
    // the budget. Never let a cut orders/transfers stream look complete.
    if (kind === 'orders' || kind === 'transfers') {
      throw new HistoryPageCapReachedError(src.slug, kind, maxPages, lastPage + 1)
    }
  },

  /** Numeric newest-first pages: a cut stream resumes by page number. */
  historyContinuation(): HistoryContinuationCapability {
    return { supported: true, mode: 'page_offset' }
  },

  parseLeaderboard: parseBitmartLeaderboardPage,
  parseProfile: parseBitmartProfile,
  parsePositions: parseBitmartPositions,
  parseHistory: parseBitmartHistory,
}

/** Parse-time ctx for in-adapter parsing (counts/stop rules only). */
function dummyCtx(src: SourceRow): ParseCtx {
  return {
    sourceSlug: src.slug,
    currency: src.currency,
    tfLabelMap: src.tf_label_map,
    scrapedAt: new Date().toISOString(),
    meta: src.meta,
  }
}

registerAdapter(bitmartAdapter)

export { bitmartAdapter }
