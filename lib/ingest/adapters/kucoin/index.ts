/**
 * KuCoin Futures copy-trading adapter ("Copy Trading Hub", spec §7 #28 /
 * §11.17). Board URL: https://www.kucoin.com/copytrading
 * Profile URL: /copytrading/trader-profile/{leadConfigId}
 *
 * Endpoints (verified by live capture 2026-06-11; overridable per-source via
 * src.meta.endpoints), base www.kucoin.com/_api/ct-copy-trade/v1/copyTrading:
 *   list:      POST rn/leaderboard/query (JSON body, pageSize≤100, totalNum)
 *   profile:   GET leadShow/{summary, overview, pnl/history?period={tf}d,
 *                currencyPreference}  (4 replayed GETs per TF)
 *   orders:    GET cross/futures/lead/order?leadConfigId&pageNum&pageSize
 *   copiers:   GET leadShow/copyTraders?leadConfigId&pageNum&pageSize
 *   positions / position-history: NOT public (visibility-gated, data:null).
 *
 * Windows: the list request has NO timeframe param. The page has two separate
 * controls: the "Filter" dialog (Days as Lead ≥7d/≥30d/≥90d/≥180d, principal,
 * lead size, PnL ranges — not a window picker) and a 7d/30d/90d dropdown at
 * the top-left of the list. The dropdown sends no request: every row of the
 * one response carries sevenDay* / thirtyDay* / ninetyDay* Pnl + PnlRatio
 * (observed 2026-12-18 on the page's own call, leaderboard/query sorted by
 * total_pnl). So all three windows are native to one response and the parser
 * selects the window's fields by ctx.timeframe.
 *
 * Not yet enabled: arena.sources.timeframes_native is {30} and only the 30D
 * metric contract is registered, so Tier-A asks for 30D only. This adapter
 * calls rn/leaderboard/query (sort ranking_score). Its recorded response
 * (2026-06-11) has only the thirtyDay* pair; on 2026-12-18 the same path,
 * requested from the page, returned the 7d/90d pairs too and the same
 * totalNum (144) as leaderboard/query (#1634). A 7D/90D parse of a response
 * without them fails the page (no rows). Note the row order of this path is
 * KuCoin's ranking_score, not the window's PnL, so a 7D/90D board must not
 * take its rank from the row position. Per-TF profile depth exists via
 * pnl/history period=7d/30d/90d.
 *
 * TradePilot badge rows (exchange ≠ 'KU') → trader_kind='bot', strategy
 * 'ai' (spec §11.17).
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
  COPIER_PAGE_CEILING,
  CopierPageCapReachedError,
  HistoryPageCapReachedError,
} from '../../core/history-page-cap'
import type {
  ContinuableHistoryKind,
  HistoryContinuationCapability,
  HistoryFetchOptions,
} from '../../core/history-continuation'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
import type { FetchSession } from '../../fetch/types'
import { pageFetcher, replayJson } from '../../fetch/capture'
import {
  captureReplayLeaderboard,
  collectionMeta,
  requireEnvelopeValue,
} from '../../fetch/replay-capture'
import { extractCopierCandidateRecords } from '../../copier-candidate-conservation'
import {
  parseKucoinHistory,
  parseKucoinLeaderboardPage,
  parseKucoinPositions,
  parseKucoinProfile,
  validateKucoinProfile,
} from './parsers'

const BASE = 'https://www.kucoin.com/_api/ct-copy-trade/v1/copyTrading'

const GET_HEADERS = { accept: 'application/json' }
const POST_HEADERS = { accept: 'application/json', 'content-type': 'application/json' }

const TF_PERIOD: Record<RankingTimeframe, string> = { 7: '7d', 30: '30d', 90: '90d' }

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

const warmedSessions = new WeakSet<FetchSession>()

/** One page load establishes cookies; everything after is same-origin JSON
 *  replay (spec §2.2). Bundled Chromium headless accepted (verified). */
async function warmSession(session: FetchSession, src: SourceRow): Promise<void> {
  if (warmedSessions.has(session)) return
  const page = await session.page()
  const url = src.leaderboard_url ?? 'https://www.kucoin.com/copytrading'
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined) // best-effort — a busy page still yields valid cookies
  warmedSessions.add(session)
}

/** Upstream page meta: rows counted before parser validation; board population as reported. */
const kucoinLeaderboardMeta = collectionMeta({
  label: 'kucoin',
  assertSuccess: requireEnvelopeValue('kucoin', ['success'], [true]),
  list: ['data', 'items'],
  total: ['data', 'totalNum'],
  pageCount: ['data', 'totalPage'],
})

const kucoinAdapter: SourceAdapter = {
  slug: 'kucoin',
  capabilities: {
    profile: true,
    positions: false, // visibility-gated (no public endpoint found)
    positionHistory: false, // leadShow/positionHistory answers data:null
    orders: true, // GET cross/futures/lead/order
    transfers: false, // no public balance-history surface
    copiers: true, // GET leadShow/copyTraders
  },

  /** One request serves every window (the query has no TF param): the same
   *  pages are captured for whichever window is asked and the parser reads
   *  that window's row fields. Only 30D is registered today. */
  async captureLeaderboard(session, src, _timeframe, options) {
    options?.signal?.throwIfAborted()
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    options?.signal?.throwIfAborted()
    const listUrl = endpoint(src, 'list', `${BASE}/rn/leaderboard/query?lang=en_US`)
    const pageSize = src.page_size ?? 100
    const sortField =
      typeof src.meta.list_sort_field === 'string' ? src.meta.list_sort_field : 'ranking_score'
    return captureReplayLeaderboard(
      { session, fetcher, src, label: 'kucoin', signal: options?.signal },
      {
        buildRequest: (pageIndex) => ({
          url: listUrl,
          method: 'POST',
          headers: POST_HEADERS,
          body: {
            criteria: [],
            sort: { field: sortField, direction: 'DESC' },
            hideFull: false,
            currentPage: pageIndex,
            pageSize,
          },
        }),
        publicRequest: {
          query: ['lang'],
          body: ['criteria', 'sort', 'hideFull', 'currentPage', 'pageSize'],
        },
        pageBinding: { location: 'body', path: ['currentPage'] },
        extractMeta: kucoinLeaderboardMeta,
        pageSize,
      }
    )
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await kucoinAdapter.captureLeaderboard!(session, src, timeframe)
    yield* capture.parsePages
  },

  /**
   * Profile bundle per TF (4 replayed GETs): identity + overview block +
   * cumulative PnL chart for the TF window + preferred-assets donut.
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
    const id = encodeURIComponent(exchangeTraderId)
    const get = (url: string) =>
      replayJson(session, fetcher, { url, method: 'GET', headers: GET_HEADERS })

    const summary = await get(
      `${endpoint(src, 'summary', `${BASE}/leadShow/summary`)}?lang=en_US&leadConfigId=${id}`
    )
    const overview = await get(
      `${endpoint(src, 'overview', `${BASE}/leadShow/overview`)}?lang=en_US&leadConfigId=${id}`
    )
    const pnlHistory = await get(
      `${endpoint(src, 'pnlHistory', `${BASE}/leadShow/pnl/history`)}?lang=en_US&leadConfigId=${id}&period=${TF_PERIOD[tf]}`
    )
    const currencyPreference = await get(
      `${endpoint(src, 'currencyPreference', `${BASE}/leadShow/currencyPreference`)}?lang=en_US&leadConfigId=${id}`
    )

    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: { summary, overview, pnlHistory, currencyPreference, timeframe: tf },
          url: `${BASE}/leadShow/summary`,
          fetchedAt,
        },
      ],
      fetchedAt,
    }
  },

  async getPositions(): Promise<RawBundle> {
    throw new Error('[kucoin] current positions are not publicly exposed')
  },

  /**
   * Orders: newest-first numeric pages with reported totalPage; stop on
   * empty/short page, on cursor overlap (oldest tradeTime ≤ cursor), or at
   * the safety cap (order books run deep — totalNum 2000+ for active
   * traders). Copiers: snapshot-style full pagination.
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
    if (kind !== 'orders' && kind !== 'copiers') {
      throw new Error(`[kucoin] history surface ${kind} not supported`)
    }
    const continuation = options?.continuation
    if (continuation !== undefined && (kind !== 'orders' || continuation.mode !== 'page_offset')) {
      throw new Error(`[kucoin] ${kind} continuation mode ${continuation.mode} not supported`)
    }
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const ctx = dummyCtx(src)
    const id = encodeURIComponent(exchangeTraderId)
    const limit = 10

    if (kind === 'orders') {
      const url = endpoint(src, 'orders', `${BASE}/cross/futures/lead/order`)
      const maxPages = Number(src.meta.history_max_pages) || 20
      // Backward continuation (#440): same budget, starting below the cut.
      const startPage = continuation?.startPage ?? 1
      const lastPage = startPage + maxPages - 1
      for (let pageIndex = startPage; pageIndex <= lastPage; pageIndex++) {
        const payload = await replayJson(session, fetcher, {
          url: `${url}?lang=en_US&leadConfigId=${id}&pageNum=${pageIndex}&pageSize=${limit}`,
          method: 'GET',
          headers: GET_HEADERS,
        })
        const rows = parseKucoinHistory(payload, 'orders', ctx)
        if (rows.length === 0) return
        yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
        if (rows.length < limit) return // last (short) page
        if (cursor !== null && continuation === undefined) {
          const oldest = rows[rows.length - 1]
          if (oldest.kind === 'orders' && oldest.ts <= cursor) {
            return // overlap reached — older pages are already stored
          }
        }
      }
      // Every page full, no overlap: the stream was cut by the page budget.
      throw new HistoryPageCapReachedError(src.slug, 'orders', maxPages, lastPage + 1)
    }

    // copiers
    const url = endpoint(src, 'copiers', `${BASE}/leadShow/copyTraders`)
    const maxPages = Number(src.meta.copier_max_pages) || 30
    // The source reports totalPage: extend the budget to cover it (bounded).
    let pageBudget = maxPages
    for (let pageIndex = 1; pageIndex <= pageBudget; pageIndex++) {
      const payload = await replayJson(session, fetcher, {
        url: `${url}?lang=en_US&leadConfigId=${id}&pageNum=${pageIndex}&pageSize=${limit}`,
        method: 'GET',
        headers: GET_HEADERS,
      })
      const candidateCount = extractCopierCandidateRecords({
        src,
        exchangeTraderId,
        pageIndex,
        payload,
      }).candidates.length
      const totalPage = Number((payload as { data?: { totalPage?: unknown } })?.data?.totalPage)
      if (candidateCount === 0) {
        if (Number.isSafeInteger(totalPage) && totalPage > pageIndex) {
          throw new Error('[kucoin] empty copier page still claims continuation')
        }
        // A successful, terminal empty first page is the evidence that this
        // trader has no copiers (#835); a later empty page adds nothing.
        if (pageIndex === 1) {
          const reportedTotal = Number(
            (payload as { data?: { totalNum?: unknown } })?.data?.totalNum
          )
          if (Number.isFinite(reportedTotal) && reportedTotal > 0) {
            throw new Error('[kucoin] empty copier page still reports copiers')
          }
          yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
        }
        return
      }
      if (Number.isSafeInteger(totalPage) && totalPage > pageBudget) {
        pageBudget = Math.min(totalPage, Math.max(maxPages, COPIER_PAGE_CEILING))
      }
      yield { pageIndex, payload, url, fetchedAt: new Date().toISOString() }
      if (Number.isSafeInteger(totalPage) && totalPage > 0) {
        if (pageIndex >= totalPage) return
        continue
      }
      if (candidateCount < limit) return
    }
    // Budget exhausted while the source still had pages: never let a cut
    // capture pass as a complete (unbounded) Tier-B copier snapshot.
    throw new CopierPageCapReachedError(src.slug, pageBudget)
  },

  parseLeaderboard: parseKucoinLeaderboardPage,
  parseProfile: parseKucoinProfile,
  validateProfile: validateKucoinProfile,
  parsePositions: parseKucoinPositions,
  /** Orders page by number (pageNum); transfers are not exposed at all. */
  historyContinuation(
    _src: SourceRow,
    kind: ContinuableHistoryKind
  ): HistoryContinuationCapability {
    return kind === 'orders'
      ? { supported: true, mode: 'page_offset' }
      : { supported: false, reason: 'surface_not_exposed' }
  },
  parseHistory: parseKucoinHistory,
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

registerAdapter(kucoinAdapter)

export { kucoinAdapter }
