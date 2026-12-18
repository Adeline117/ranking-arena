/**
 * BingX adapter (spec §11.12) — one adapter serves bingx_futures +
 * bingx_spot via src.meta.boardKey. v1 crawls only the Perpetual product.
 *
 * SIGNED BOARD. The board endpoint POST .../copy-trade-facade/v1/trader/search
 * requires a per-request `sign` header computed by the site's JS from a
 * runtime secret (not self-reproducible — verified by brute force), and the
 * API host rotates (qq-os.com ↔ we-api.com). The sign covers the request
 * BODY + headers but NOT the URL query, and stays valid for ≥12 min (verified).
 * So the adapter HARVESTS one live signed request from the page (via
 * session.capture(), triggered by a pagination click), then replays every
 * page by rewriting the URL query while reusing the captured host + signed
 * headers + body verbatim.
 *
 * bingx_futures board (#711, probed 2026-12-03): the page's default request
 * is a 99-row curated list (rankType=recommend); the full "All Traders"
 * board is the same search WITHOUT rankType, about 1,100 accounts. pageId
 * counts from 0. A row is one copy-trading account ("{uid}_{apiIdentity}"),
 * and a user can lead several. See BINGX_FUTURES_LEADERBOARD_EXHAUSTION.
 *
 * One board serves all three TFs: the request is the 30-day board
 * (filterDays is in the signed body) and each row's `rankStat` carries every
 * metric for all periods, so parseBingxLeaderboardPage reads the requested
 * TF's figures from the same payload. The 7D and 90D boards are therefore the
 * 30-day board's members in its order, not separately ranked boards.
 *
 * The spot board has no attempt-bound capture, on purpose (#864). Public-page
 * probe 2026-12-18 (not signed in): POST .../copy-trade-facade/v2/spot/trader/
 * search?pageId&pageSize, body {}, same signed headers. Three passes read 69
 * rows in 6 pages (12 x 5 + 9) with total 69 on every page, 69 distinct uids,
 * the same order each time; pageId 6 answers total 0. But it has NO 7/30/90-day
 * window: no window parameter (filterDays / sort in the query change nothing,
 * the body is signed), and its only figures, rankStat.accEarningRatio and
 * rankStat.totalEarnings, are since-inception: they equal the trader detail
 * page's all-time ROI / Cumulative PnL, and rankStat.chart starts at 0 and has
 * about daysSinceBecameTrader points ending at accEarningRatio. Rankings never
 * use inception (types.ts, spec §1.1-B), so no window can be declared without
 * inventing it. Also, trader.uid is a bare 19-digit JSON number (> 2^53) with
 * no string copy on the row, so JSON.parse rounds the row key.
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type {
  HistoryKind,
  ParsedHistoryRow,
  ParsedPosition,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../core/types'
import { registerAdapter, type SourceAdapter } from '../../core/adapter'
import type { HistoryContinuationCapability } from '../../core/history-continuation'
import { CopierPageCapReachedError, HistoryPageCapReachedError } from '../../core/history-page-cap'
import type { FetchSession, ReplayRequestTemplate } from '../../fetch/types'
import {
  apiFetcher,
  isPartitionedNumericLeaderboardCapture,
  type NumericLeaderboardPageMeta,
} from '../../fetch/capture'
import { captureReplayLeaderboard } from '../../fetch/replay-capture'
import type { LeaderboardExhaustionDeclaration } from '../../acquisition-exhaustion'
import {
  parseBingxAccountId,
  parseBingxLeaderboardPage,
  parseBingxHistory,
  parseBingxPositions,
  type BingxAccountId,
} from './parsers'

const SEARCH_RE = /copy-trade-facade\/v\d+\/trader\/search/

/** The probed page size: the board answers at most 12 rows whatever pageSize asks (#711). */
export const BINGX_LEADERBOARD_PAGE_SIZE = 12

/** Sanity bound on data.total (about 1,100 on 2026-12-03); it sizes the page loop. */
const MAX_BOARD_TOTAL = 20_000

/**
 * Exhausted-completeness contract for bingx_futures (registered in
 * arena.leaderboard_exhaustion_contracts).
 *
 * Probed 2026-12-03 on the public page (#711): the "All Traders" board
 * (trader/search without rankType) reported total 1100 / 1091 on every page
 * of a clean pass, pages 0..ceil(total/12)-1 held 8 to 12 rows each (1020 /
 * 1012 rows in all), the next page was empty, and every row carried a
 * distinct traderAccountGradeVO.uidAndApi. data.total is therefore not the
 * population and a short page is not the end; the page count follows from the
 * total, as on bitmart_futures.
 *
 * ASSUMPTION, not proven: the rows missing against the total (80 and 79 in
 * the two clean passes) are rows the board hides after paging. Nothing in the
 * response reports them separately.
 *
 * The board is recomputed from time to time. A pass that straddles it sees
 * the total change and rows repeat (one probed pass: total 1100 -> 1090, 31
 * repeated rows). Such a pass is refused here, with no drift allowance: a
 * repeated row means another one was pushed out unread.
 */
export const BINGX_FUTURES_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze(
  {
    completeness_mode: 'exhausted' as const,
    list_path: ['data', 'result'],
    row_key_path: ['traderAccountGradeVO', 'uidAndApi'],
    end_signal: { kind: 'reported_total_pages' as const, path: ['data', 'total'] },
    board_version: { kind: 'first_page_reread' as const },
    max_duplicate_rows: 0,
  }
)

/**
 * Load the board and capture one live signed trader/search request. A
 * pagination click makes the SPA fire it with a fresh `sign`; capture()
 * records the host + signed headers + body, which are then replayed verbatim.
 * Harvested for every capture: the sign is only known to stay valid for about
 * 12 minutes, and three windows are captured back to back.
 */
async function harvestSignedSearch(
  session: FetchSession,
  src: SourceRow
): Promise<ReplayRequestTemplate> {
  const page = await session.page()
  const url = src.leaderboard_url ?? 'https://bingx.com/en/CopyTrading'
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {})

  const capture = await session.capture(SEARCH_RE)
  // Trigger the SPA to issue a signed search (pagination → trader/search).
  const next = page
    // .page-cell / .jump-cell_next are the pager's classes as seen 2026-12-03;
    // the others are earlier layouts.
    .locator(
      '.page-cell:not(.active), .jump-cell_next, [class*=pagination] [class*=next], ' +
        'li[title="Next"], button:has-text("Next")'
    )
    .first()
  await next.click({ timeout: 8_000 }).catch(() => {
    // Some layouts page via a "load more" / page-number control instead.
  })

  try {
    const exchange = await capture.first(20_000)
    return exchange.template
  } finally {
    capture.dispose()
  }
}

/**
 * The harvested request must be the futures board's own unfiltered search:
 * the body is signed and replayed as is, so a filter in it would silently
 * narrow the board. The spot board is another endpoint and is not captured
 * (see the header, #864).
 */
function assertFuturesSearchTemplate(template: ReplayRequestTemplate): void {
  const url = new URL(template.url)
  if (!/\/copy-trade-facade\/v1\/trader\/search$/.test(url.pathname)) {
    throw new TypeError('[bingx] harvested request is not the futures trader/search')
  }
  if (template.method !== 'POST') {
    throw new TypeError('[bingx] harvested trader/search must be a POST')
  }
  const body = template.body as Record<string, unknown> | null | undefined
  if (
    body === null ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).sort().join(',') !== 'conditions,filterDays' ||
    body.filterDays !== 30 ||
    !Array.isArray(body.conditions) ||
    body.conditions.length !== 0
  ) {
    throw new TypeError(
      '[bingx] harvested trader/search body must be exactly {filterDays: 30, conditions: []}'
    )
  }
}

/**
 * Page N (1-based) of the "All Traders" board on the harvested host: pageId
 * N - 1 (the board counts from 0; pageId 1 is the SECOND page), no rankType
 * (the page's default request carries rankType=recommend, a 99-row curated
 * list). The sign does not cover the query.
 *
 * Ordered by 30-day PnL (the page's "PnL" sort: accEarning desc, which is
 * rankStat.cumulativeProfitLoss30d strictly descending). Probed 2026-12-03
 * (#888): 980 rows carried 980 distinct values, and three full passes had no
 * repeated row. The copier-count sort (followerNum) must not be used: 706 of
 * 980 rows tied at 0 copiers, the order inside a tie changes between
 * requests, and the first deployed capture repeated 43 rows and missed as
 * many. `sort` is a whitelist (uid, id, createTime and multi-key values
 * answer code 100500), so no unique key is on offer. The PnL values are live:
 * a row can still change pages during a pass, and that pass is refused.
 */
function boardPageUrl(templateUrl: string, pageIndex: number): string {
  const harvested = new URL(templateUrl)
  const url = new URL(`${harvested.origin}${harvested.pathname}`)
  url.searchParams.set('pageId', String(pageIndex - 1))
  url.searchParams.set('pageSize', String(BINGX_LEADERBOARD_PAGE_SIZE))
  url.searchParams.set('sort', 'accEarning')
  url.searchParams.set('order', 'desc')
  return url.toString()
}

/** Page meta: data.total counts hidden rows, so it is never a population. */
function bingxLeaderboardMeta(payload: unknown): NumericLeaderboardPageMeta {
  const root = payload as { code?: unknown; data?: unknown } | null
  if (root?.code !== 0) {
    throw new TypeError(
      `[bingx] leaderboard response code=${JSON.stringify(root?.code)} is not a success answer`
    )
  }
  const data = root.data as { result?: unknown; total?: unknown } | null | undefined
  if (!data || !Array.isArray(data.result)) {
    throw new TypeError('[bingx] leaderboard response must contain data.result')
  }
  if (data.result.length > BINGX_LEADERBOARD_PAGE_SIZE) {
    throw new TypeError('[bingx] leaderboard page holds more rows than the page size')
  }
  if (typeof data.total === 'number' && data.total > MAX_BOARD_TOTAL) {
    throw new TypeError(`[bingx] leaderboard data.total must be at most ${MAX_BOARD_TOTAL}`)
  }
  return {
    rowCount: data.result.length,
    reportedPopulation: null,
    reportedPageCount: null,
    reportedCurrentPage: null,
    reportedPageSize: null,
  }
}

const ACCOUNT_ENUM: Record<string, string> = {
  futures: 'BINGX_SWAP_FUTURES',
  spot: 'BINGX_SPOT',
}
/** Detail-page record endpoints (signed GET; sign covers the query so pages
 *  can't be replayed — we capture the browser's own signed response). */
const POSITION_RE = /copy-trade-processor\/trader-open\/current-position/
const HISTORY_RE = /copy-trade-processor\/trader-open\/history-order/
const FOLLOWERS_RE = /copy-trade-processor\/trader-open\/followers/
const TRANSFER_RE = /copy-trade-processor\/trader-open\/transfer-detail/

function boardKey(src: SourceRow): 'futures' | 'spot' {
  return src.meta.boardKey === 'spot' ? 'spot' : 'futures'
}

function detailUrl(src: SourceRow, uid: string, apiIdentity: string): string {
  const account = ACCOUNT_ENUM[boardKey(src)] ?? ACCOUNT_ENUM.futures
  return `https://bingx.com/en/CopyTrading/${uid}?accountEnum=${account}&apiIdentity=${apiIdentity}`
}

/**
 * The (uid, apiIdentity) pair that routes a trader's detail page.
 *
 * A trader captured since #711 is an account: its id is "{uid}_{apiIdentity}"
 * and both parts come from the id itself, so the route never depends on
 * traderMeta. An id holding an underscore that is not a well-formed account
 * id is refused (it throws): nothing is guessed from a damaged id.
 *
 * A trader stored before #711 has a bare uid; its apiIdentity is the one the
 * board put on traderMeta. Without it there is no route (null).
 */
export function bingxDetailRoute(
  exchangeTraderId: string,
  traderMeta: Record<string, unknown> | null | undefined
): BingxAccountId | null {
  if (exchangeTraderId.includes('_')) return parseBingxAccountId(exchangeTraderId)
  if (!/^[0-9]{1,20}$/.test(exchangeTraderId)) {
    throw new TypeError('[bingx] trader id must be a uid or a "{uid}_{apiIdentity}" account id')
  }
  const apiIdentity = traderMeta?.bingx_api_identity
  if (typeof apiIdentity !== 'string' || !/^[0-9]{1,20}$/.test(apiIdentity)) return null
  return { uid: exchangeTraderId, apiIdentity }
}

/**
 * Harvest ONE record surface from the trader detail SPA: navigate (uid +
 * apiIdentity route the API account), then capture the browser's own signed
 * response — the sign covers the URL query so a plain replay 401s (code
 * 100005). `tabLabel` triggers tab-lazy surfaces. Every record surface is
 * tab-lazy: since 2026-12 the page opens on "Overview" and only requests
 * current-position after the "Positions" tab is clicked (live probe, #917).
 * Returns the parsed JSON or null.
 */
async function harvestRecordSurface(
  session: FetchSession,
  src: SourceRow,
  uid: string,
  traderMeta: Record<string, unknown> | null | undefined,
  matcher: RegExp,
  tabLabel: string | null
): Promise<unknown> {
  const route = bingxDetailRoute(uid, traderMeta)
  if (route === null) return null // can't route without an apiIdentity
  const page = await session.page()
  const capture = await session.capture(matcher)
  try {
    await page.goto(detailUrl(src, route.uid, route.apiIdentity), {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    })
    // Activity/marketing overlays can intercept the tab click.
    await page
      .evaluate(() =>
        document
          .querySelectorAll('[class*=mask],[class*=Modal],[class*=modal]')
          .forEach((e) => e.remove())
      )
      .catch(() => {})
    if (tabLabel) {
      await page
        .getByText(tabLabel, { exact: true })
        .first()
        .click({ timeout: 8_000 })
        .catch(() => {})
    }
    const exchange = await capture.first(20_000)
    return exchange.responseJson
  } catch {
    return null // one dead surface must never sink the tier-C job
  } finally {
    capture.dispose()
  }
}

const bingxAdapter: SourceAdapter = {
  slug: 'bingx',
  capabilities: {
    // Per-TF stats come from the board's all-period rankStat. Records
    // (positions/orders/copiers) harvested from the signed detail SPA
    // (headful capture 2026-07-02). No position_history endpoint (open+close
    // are separate order rows → orders); no transfers surface.
    profile: false,
    positions: true,
    positionHistory: false,
    orders: true,
    transfers: true,
    copiers: true,
  },

  /**
   * One board serves every window: the request is the 30-day "All Traders"
   * board and each row carries the 7/30/90-day figures. The 7D and 90D
   * captures therefore hold the same members in the same order as the 30D
   * one, read at their own time; they are not separately ranked boards.
   */
  async captureLeaderboard(session, src, _timeframe, options) {
    if (boardKey(src) !== 'futures') {
      throw new Error(
        '[bingx] only the futures board has an attempt-bound capture: the spot board ' +
          'reports since-inception figures only, no 7/30/90-day window (#864)'
      )
    }
    const pageSize = src.page_size
    if (pageSize !== BINGX_LEADERBOARD_PAGE_SIZE) {
      throw new TypeError(
        `[bingx] source page_size must be ${BINGX_LEADERBOARD_PAGE_SIZE} (the probed page size)`
      )
    }
    options?.signal?.throwIfAborted()
    const template = await harvestSignedSearch(session, src)
    assertFuturesSearchTemplate(template)
    options?.signal?.throwIfAborted()
    const fetcher = apiFetcher(await session.api())
    return captureReplayLeaderboard(
      { session, fetcher, src, label: 'bingx', signal: options?.signal },
      {
        buildRequest: (pageIndex) => ({
          url: boardPageUrl(template.url, pageIndex),
          method: 'POST',
          headers: template.headers, // signed headers verbatim (sign covers body)
          body: template.body,
        }),
        // Only the board semantics enter RAW: the signed and device headers never do.
        publicRequest: {
          query: ['pageId', 'pageSize', 'sort', 'order'],
          body: ['filterDays', 'conditions'],
        },
        pageBinding: { location: 'query_zero_based', key: 'pageId' },
        extractMeta: bingxLeaderboardMeta,
        pageSize,
        exhaustion: BINGX_FUTURES_LEADERBOARD_EXHAUSTION,
      }
    )
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await bingxAdapter.captureLeaderboard!(session, src, timeframe)
    if (isPartitionedNumericLeaderboardCapture(capture)) {
      throw new Error('[bingx] the board is one page sequence')
    }
    yield* capture.parsePages
  },

  // Profile stats are fully covered by the board rankStat superset — no
  // separate profile fetch needed (parseProfile is a no-op).
  async getProfile(): Promise<RawBundle> {
    return { pages: [], fetchedAt: new Date().toISOString() }
  },

  async getPositions(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    traderMeta?: Record<string, unknown> | null
  ): Promise<RawBundle> {
    const fetchedAt = new Date().toISOString()
    const url =
      'https://bingx.com/api/copy-trade-facade/v1/copy-trade-processor/trader-open/current-position'
    const payload = await harvestRecordSurface(
      session,
      src,
      exchangeTraderId,
      traderMeta,
      POSITION_RE,
      'Positions'
    )
    if (payload === null) return { pages: [], fetchedAt }
    return { pages: [{ pageIndex: 1, payload, url, fetchedAt }], fetchedAt }
  },

  /** Records via the signed detail SPA (headful). The sign covers the query so
   *  pages can't be replayed — we harvest the browser's first-page response
   *  (deeper pagination is served from arena.* by the records route). */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    _cursor: string | null,
    traderMeta?: Record<string, unknown> | null
  ): AsyncIterable<RawPage> {
    const fetchedAt = new Date().toISOString()
    let matcher: RegExp
    let tab: string
    let url: string
    if (kind === 'orders') {
      matcher = HISTORY_RE
      tab = 'Trades'
      url =
        'https://bingx.com/api/copy-trade-facade/v1/copy-trade-processor/trader-open/history-order'
    } else if (kind === 'copiers') {
      matcher = FOLLOWERS_RE
      tab = 'Copier Data'
      url = 'https://bingx.com/api/copy-trade-facade/v1/copy-trade-processor/trader-open/followers'
    } else if (kind === 'transfers') {
      matcher = TRANSFER_RE
      tab = 'Transfer Records'
      url =
        'https://bingx.com/api/copy-trade-facade/v1/copy-trade-processor/trader-open/transfer-detail'
    } else {
      return // position_history not exposed by bingx
    }
    const payload = await harvestRecordSurface(
      session,
      src,
      exchangeTraderId,
      traderMeta,
      matcher,
      tab
    )
    if (payload === null) return
    yield { pageIndex: 1, payload, url, fetchedAt }
    // Only the browser's first page is reachable (the sign covers the query).
    // Copiers report no total, so the snapshot can never be proven complete;
    // trades/transfers are complete only when data.total fits on this page.
    if (kind === 'copiers') throw new CopierPageCapReachedError(src.slug, 1)
    const data = (payload as Record<string, unknown> | null)?.data as
      | Record<string, unknown>
      | null
      | undefined
    const rows = Array.isArray(data?.result) ? data.result.length : 0
    const total = Number(data?.total)
    if (!Number.isSafeInteger(total) || total > rows) {
      throw new HistoryPageCapReachedError(src.slug, kind, 1)
    }
  },

  parseLeaderboard: parseBingxLeaderboardPage,
  parseProfile: () => ({ stats: [], series: [], nickname: null, avatarUrlOrigin: null }),
  parsePositions: parseBingxPositions,
  parseHistory: parseBingxHistory,

  /**
   * Records are harvested from the browser-rendered first page of each tab;
   * there is no page/time parameter we control, so a cut cannot be resumed.
   */
  historyContinuation(): HistoryContinuationCapability {
    return { supported: false, reason: 'browser_harvest_first_page_only' }
  },
}

registerAdapter(bingxAdapter)

export { bingxAdapter }
