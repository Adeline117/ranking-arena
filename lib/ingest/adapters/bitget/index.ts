/**
 * Bitget adapter (Phase 0 reference source — spec §15 Phase 0, §11.4).
 * One adapter serves bitget_futures / bitget_spot / bitget_cfd; the board
 * is selected by src.meta.boardKey. Known JSON endpoints (from the legacy
 * connector, overridable per-source via src.meta.endpoints):
 *   list (UTA): POST /v1/trigger/public/uta/traderView (futures; spot/cfd below)
 *   profile:    POST /v1/trigger/trace/public/traderDetailPageV2 {traderUid}
 *   charts:     POST /v1/trigger/trace/public/cycleData {triggerUserId, cycleTime}
 *   CFD profile: POST /v1/trace/mt5/public/{details,performance}
 *               {portfolioId[, cycleTime]} (./profile-capture-contract.ts)
 * (legacy trader/detail + profitList endpoints are dead — verified 2026-06-11)
 *
 * WORKER-ONLY MODULE (imported via adapters/register in the worker).
 */

import type {
  HistoryKind,
  ParsedLeaderboardRow,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  Timeframe,
} from '../../core/types'
import { registerAdapter, type ProfileFetchOptions, type SourceAdapter } from '../../core/adapter'
import { assertSourceSurfaceSupported } from '../../core/surface-capabilities'
import type { FetchSession } from '../../fetch/types'
import {
  capturePartitionedNumericLeaderboard,
  pageFetcher,
  replayJson,
  UpstreamGoneError,
} from '../../fetch/capture'
import {
  leaderboardExhaustionDeclarationSchema,
  type LeaderboardExhaustionDeclaration,
} from '../../acquisition-exhaustion'
import { LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT } from '../../acquisition-manifest'
import { ATTEMPT_BOUND_LEADERBOARD_ACQUISITION_CONTRACT } from '../../acquisition-attempts'
import {
  allowlistedPublicRequest,
  captureReplayLeaderboard,
  collectionMeta,
  replayCaptureCallerPageCap,
  requireEnvelopeValue,
} from '../../fetch/replay-capture'
import {
  BITGET_FUTURES_SEGMENT_PARTITIONS,
  parseBitgetHistory,
  parseBitgetLeaderboardPage,
  parseBitgetPositions,
  parseBitgetProfile,
} from './parsers'
import {
  HISTORY_TERMINAL_CLAIM_CONTRACT,
  type HistoryTerminalClaim,
  type HistoryTerminalClaimReason,
} from '../../history-acquisition'
import { PositionHistoryPageCapReachedError } from '../../core/history-page-cap'
import {
  BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT,
  BITGET_POSITION_HISTORY_URL,
  bitgetPositionHistoryTerminalVerifier,
} from './history-terminal'
import { BITGET_CFD_PROFILE_URLS } from './profile-capture-contract'
import {
  BITGET_FUTURES_CYCLE_DATA_URL,
  BITGET_FUTURES_PROFILE_CAPTURE,
} from './futures-profile-capture-contract'
import {
  BITGET_FUTURES_UTA_PERFORMANCE_URL,
  BITGET_FUTURES_UTA_PROFILE_CAPTURE,
} from './futures-uta-profile-capture-contract'
import { getProfileCaptureContract } from '../../profile-capture/contract'

const BASE = 'https://www.bitget.com/v1/trigger/trace/public'
const TRACE_BASE = 'https://www.bitget.com/v1/trigger/trace'
/** UTA portfolio-trader profile family (board rows with type=2; keyed by
 *  portfolioId from traders.meta — traderUid is rejected). Profile page:
 *  /zh-CN/copy-trading/futures-trader/{portfolioId} (verified 2026-06-11). */
const UTA_BASE = 'https://www.bitget.com/v1/trigger/public/uta'

/** UTA board-list endpoints per boardKey (verified by live capture 2026-06). */
const UTA_LIST_ENDPOINTS: Record<string, string> = {
  futures: 'https://www.bitget.com/v1/trigger/public/uta/traderView',
  spot: 'https://www.bitget.com/v1/trace/spot/public/uta/traderView',
  cfd: 'https://www.bitget.com/v1/trace/mt5/public/traderView',
}

const UTA_HEADERS = {
  'content-type': 'application/json;charset=UTF-8',
  language: 'zh_CN',
  locale: 'zh_CN',
  website: 'copy',
  terminaltype: '1',
}

/**
 * UTA board page meta (public probe 2026-11-15, all three boards × 7/30/90):
 * success envelope is the string code "200"; `data.rows` is the board page;
 * `data.totals` is only this page's row count; `data.maxShowSizes` is the
 * board population. Spot and CFD boards page out to exactly maxShowSizes
 * distinct traders (cfd 30D 208 = 6×30+28, cfd 7D 204, spot 30D/7D 5416 =
 * 180×30+16) and then serve an empty page.
 *
 * The futures board has no completeness proof and no registered contract
 * (#715). Public probe 2026-11-30 (30D, pageSize 30): maxShowSizes is 9,433 on
 * every window and every page, but the board is served only to a page between
 * 81 and 99 (page 80 is full with nextFlag true, page 100 is past the end).
 * A page past the served end is not empty: it answers a 10-row page with
 * nextFlag false, and that page is not fixed (pages 100, 150, 313-316 answered
 * one set of ten traders, pages 311 and 312 another, no trader in common). By
 * page 62 every row is a zero-activity trader (ROI 0, PnL 0, no followers),
 * which the board orders in no stable order. So a read reaches at most about a
 * third of the reported total, and the short page that ends it can come from
 * any page past the served end:
 *  - total mode: accepted rows never reach 9,433, so it never binds;
 *  - exhausted + reported_total_drift: the gap to 9,433 is about 70% of the
 *    board, far past the 1% ceiling (MAX_REPORTED_TOTAL_DRIFT_BPS);
 *  - exhausted + first_page_reread: would drop the reported total and certify
 *    a sample of the zero-activity tail as the whole board.
 * pageSize above 30 is answered with 20 rows, so the page cannot be widened.
 * None of these proves the whole board, so bitget_futures proves only its
 * non-zero rows, read in two ROI-sorted segments
 * (BITGET_FUTURES_LEADERBOARD_EXHAUSTION).
 */
const bitgetLeaderboardMeta = collectionMeta({
  label: 'bitget',
  assertSuccess: requireEnvelopeValue('bitget', ['code'], ['200']),
  list: ['data', 'rows'],
  total: ['data', 'maxShowSizes'],
})

/**
 * Exhausted-completeness contract for bitget_spot (registered in
 * arena.leaderboard_exhaustion_contracts). The board is ~5,400 traders in 181
 * pages of 30, about eight minutes per window at the paced budget, and its
 * ranks move while it is paged: a trader crossing the cursor is read twice and
 * another slides past unread, so the total mode (accepted rows = maxShowSizes,
 * no duplicate) refused every capture (production 2026-11: 5,414 reported,
 * 5,410-5,412 distinct, 2-4 duplicates). Public probe 2026-11-24, eight full
 * reads over 7/30/90 days at the paced interval: every read ends on a real
 * short page (181, 15 rows) followed by an empty page; the reported total
 * moved by 0-1; 1-6 rows were read twice and as many were missing.
 *
 * The capture therefore reads to the short (or empty) final page, and the
 * proof bounds how far the board moved: the totals the pages report, the
 * distinct rows against the last total and the duplicate rows each stay
 * within 0.35% of the last reported total (18 rows at 5,415, three times the
 * largest measured drift), and never above 20 rows.
 *
 * The allowance is also the most rows a capture judged complete may be
 * missing, so it is a few times the measured drift, not the 1% ceiling.
 *
 * bitget_cfd has its own contract (BITGET_CFD_LEADERBOARD_EXHAUSTION), and
 * bitget_futures its own (BITGET_FUTURES_LEADERBOARD_EXHAUSTION). It is
 * not the old name of bitget_cfd: the CFD board is the MT5 board
 * (/v1/trace/mt5/public/traderView, ~220 portfolios, columns total_profit and
 * aum), the futures board the UTA futures board
 * (/v1/trigger/public/uta/traderView, columns total_income,
 * total_follow_trade_amount, max_retracement and score); a trader may lead a
 * portfolio on each, with different portfolioIds.
 */
export const BITGET_SPOT_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze({
  completeness_mode: 'exhausted' as const,
  list_path: ['data', 'rows'],
  row_key_path: ['traderUid'],
  end_signal: { kind: 'short_page' as const },
  board_version: {
    kind: 'reported_total_drift' as const,
    path: ['data', 'maxShowSizes'],
    max_drift_bps: 35,
  },
  max_duplicate_rows: 20,
})

/**
 * Exhausted-completeness contract for bitget_cfd (registered in
 * arena.leaderboard_exhaustion_contracts): one ranked row per trader.
 *
 * Each board row is one portfolio. A trader may lead several (a type 1
 * copy-trading portfolio and a type 2 UTA portfolio), so the same traderUid
 * appears on more than one row. Public probe 2026-11-27, four full reads of
 * 7/30/90 days at the paced interval: 191 / 220 / 224 rows, as many distinct
 * portfolioIds as the board reports, and 188 / 218 / 222 distinct traders
 * (3 / 2 / 2 traders with two portfolios), identical on every read; every
 * read ended on a short page followed by an empty one. The total mode
 * (accepted traders = maxShowSizes) therefore refused every capture.
 *
 * The proof counts portfolios: each read exactly once (no duplicate is
 * tolerated) and exactly as many as the last reported total. The reported
 * total may move by 0.6% between pages (max_drift_bps 60: one row at 167-333
 * portfolios, so 7D 191, 30D 220 and 90D 224 each tolerate a move by 1 and
 * none tolerates 2; 50 bps would floor 7D's 191 to 0): in 12 window reads of
 * the probe it moved once, between 224 and 225 during a 90D read. The ranking then keeps, per
 * traderUid, the portfolio with the best rank (the staging dedupe keeps the
 * lower rank) and records the merge on that row (bitgetIdentityMergeExtras).
 * The kept row is one real portfolio's figures, not the trader's combined
 * performance.
 */
export const BITGET_CFD_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration = Object.freeze({
  completeness_mode: 'exhausted' as const,
  list_path: ['data', 'rows'],
  row_key_path: ['portfolioId'],
  end_signal: { kind: 'short_page' as const },
  board_version: {
    kind: 'reported_total_drift' as const,
    path: ['data', 'maxShowSizes'],
    max_drift_bps: 60,
  },
  max_duplicate_rows: 0,
  identity_merge: { kind: 'best_rank' as const, identity_path: ['traderUid'] },
})

/**
 * Exhausted-completeness contract for bitget_futures (#715): only the traders
 * whose ROI is not zero (owner decision 2026-11-30, #715).
 *
 * The board reports 9,433 traders (maxShowSizes) but serves about a third of
 * them; past its non-zero rows it lists ~8,000 zero-activity traders in one
 * ROI = 0 tie that is not served in a stable order (see bitgetLeaderboardMeta).
 * Public probe 2026-11-30, three full reads of 7/30/90 days in each direction
 * (470 paced requests): sorted by ROI (sortRule 2) the board is strictly
 * ordered both ways (sortFlag 0 descending, sortFlag 1 ascending; 0 order
 * breaks in 18 reads), and the rows above zero (descending) and below zero
 * (ascending) were identical in set, order and value on every read: 7D 491 +
 * 459, 30D 405 + 701, 90D 588 + 1,044. Their first ROI = 0 row was at the same
 * place on every read, far before the served end.
 *
 * So the board is read in two segments, one V4 partition each: descending to
 * the first page holding a row of ROI 0 or below, then ascending to the first
 * page holding a row of ROI 0 or above (signed_boundary on the profit_rate
 * column of itemVoList); each segment's first page and boundary page are read
 * again after both. The rows past each boundary are excluded (counted, never
 * published, never rejected). A row keys by portfolioId (type 2) or, without
 * one, by traderUid (type 1); no row may be read twice. One row per trader:
 * a trader leading two portfolios keeps the best-ranked one (identity_merge,
 * as bitget_cfd). Rows with ROI exactly 0 but a non-zero PnL sit in the
 * unreadable tie and are excluded with it; the source label says so.
 */
export const BITGET_FUTURES_LEADERBOARD_EXHAUSTION: LeaderboardExhaustionDeclaration =
  Object.freeze(
    leaderboardExhaustionDeclarationSchema.parse({
      completeness_mode: 'exhausted',
      list_path: ['data', 'rows'],
      row_key_path: ['portfolioId'],
      row_key_fallback_path: ['traderUid'],
      end_signal: {
        kind: 'signed_boundary',
        value_column: {
          list_path: ['itemVoList'],
          match_path: ['showColumnCode'],
          match_value: 'profit_rate',
          value_path: ['comparedValue'],
        },
      },
      board_version: { kind: 'segment_reread' },
      max_duplicate_rows: 0,
      identity_merge: { kind: 'best_rank', identity_path: ['traderUid'] },
    })
  )

/** The futures board's page meta: maxShowSizes is not its population (#715). */
const bitgetFuturesSegmentMeta = collectionMeta({
  label: 'bitget',
  assertSuccess: requireEnvelopeValue('bitget', ['code'], ['200']),
  list: ['data', 'rows'],
})

const BITGET_LEADERBOARD_PUBLIC_BODY = [
  'pageNo',
  'pageSize',
  'sortRule',
  'sortFlag',
  'dataCycle',
  'fullStatus',
  'languageType',
] as const

function bitgetLeaderboardBody(
  pageIndex: number,
  pageSize: number,
  sortFlag: number,
  timeframe: RankingTimeframe
): Record<string, unknown> {
  return {
    pageNo: pageIndex,
    pageSize,
    sortRule: 2,
    sortFlag,
    dataCycle: timeframe,
    fullStatus: 1,
    languageType: 1,
  }
}

/**
 * bitget_futures: two segments of the ROI-sorted board, one partition each
 * (BITGET_FUTURES_LEADERBOARD_EXHAUSTION).
 */
function captureBitgetFuturesLeaderboard(
  session: FetchSession,
  src: SourceRow,
  timeframe: RankingTimeframe,
  listUrl: string,
  signal?: AbortSignal
) {
  const pageSize = src.page_size ?? 30
  const callerPageCap = replayCaptureCallerPageCap(src.meta.max_pages, 'bitget')
  const projectPublicRequest = allowlistedPublicRequest({ body: BITGET_LEADERBOARD_PUBLIC_BODY })
  return capturePartitionedNumericLeaderboard({
    session,
    fetcher: pageFetcher(session),
    signal,
    exhaustion: BITGET_FUTURES_LEADERBOARD_EXHAUSTION,
    partitions: Object.entries(BITGET_FUTURES_SEGMENT_PARTITIONS).map(
      ([partitionId, { segment, sortFlag }]) => ({
        partitionId,
        segment,
        buildRequest: (pageIndex: number) => ({
          url: listUrl,
          method: 'POST' as const,
          headers: UTA_HEADERS,
          body: bitgetLeaderboardBody(pageIndex, pageSize, sortFlag, timeframe),
        }),
        projectPublicRequest,
        pageBinding: { location: 'body' as const, path: ['pageNo'] },
        extractMeta: bitgetFuturesSegmentMeta,
        pageSize,
        callerPageCap,
      })
    ),
  })
}

function exhaustionFor(src: SourceRow): LeaderboardExhaustionDeclaration | undefined {
  if (src.slug === 'bitget_spot') return BITGET_SPOT_LEADERBOARD_EXHAUSTION
  if (src.slug === 'bitget_cfd') return BITGET_CFD_LEADERBOARD_EXHAUSTION
  return undefined
}

/**
 * bitget_cfd ranks one row per trader: the kept (best-ranked) portfolio
 * records which portfolio it is and how many other portfolios of the same
 * trader were merged into it. Written on every kept row (0 for a trader with
 * one portfolio) so a later board never leaves a stale count behind.
 */
export function bitgetIdentityMergeExtras(
  kept: ParsedLeaderboardRow,
  merged: readonly ParsedLeaderboardRow[]
): ParsedLeaderboardRow {
  const meta = kept.traderMeta ?? {}
  return {
    ...kept,
    headlineExtras: {
      ...(kept.headlineExtras ?? {}),
      ranked_portfolio_id: typeof meta.portfolio_id === 'string' ? meta.portfolio_id : null,
      ranked_portfolio_type:
        typeof meta.bitget_trader_type === 'number' ? meta.bitget_trader_type : null,
      merged_portfolio_count: merged.length,
    },
  }
}

function endpoint(src: SourceRow, key: string, fallback: string): string {
  const endpoints = (src.meta.endpoints ?? {}) as Record<string, string>
  return endpoints[key] ?? fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function historyTerminalClaim(
  reason: HistoryTerminalClaimReason,
  pageOrdinal: number
): HistoryTerminalClaim {
  return {
    contract: HISTORY_TERMINAL_CLAIM_CONTRACT,
    observations: [{ segment_id: 'default', reason, page_ordinal: pageOrdinal }],
  }
}

/**
 * Bitget's WAF 403s cold API hits; one page load establishes the session
 * cookies and the rest is pure JSON replay (spec §2.2). Warm once per
 * FetchSession — the persistent context keeps cookies across runs, so
 * subsequent sessions usually replay without a fresh page load.
 */
const warmedSessions = new WeakSet<FetchSession>()

async function warmSession(session: FetchSession, src: SourceRow): Promise<void> {
  if (warmedSessions.has(session)) return
  const page = await session.page()
  const url = src.leaderboard_url ?? 'https://www.bitget.com/zh-CN/copy-trading/futures'
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  try {
    await page.waitForLoadState('networkidle', { timeout: 20_000 })
  } catch {
    // networkidle is best-effort — a busy page still yields valid cookies
  }
  warmedSessions.add(session)
}

/** Session-scoped detailV2 cache (LRU-ish: cleared per trader change is
 *  unnecessary — Tier-B visits each trader once, 3 TFs back to back). */
const detailV2Cache = new WeakMap<FetchSession, Map<string, unknown>>()

async function cachedDetailV2(
  session: FetchSession,
  traderId: string,
  fetch: () => Promise<unknown>
): Promise<unknown> {
  let cache = detailV2Cache.get(session)
  if (!cache) {
    cache = new Map()
    detailV2Cache.set(session, cache)
  }
  if (cache.has(traderId)) return cache.get(traderId)
  const value = await fetch()
  // Bound memory on long sessions: keep only the most recent traders.
  if (cache.size > 50) cache.clear()
  cache.set(traderId, value)
  return value
}

/** Business code of a portfolio endpoint answering an unknown or closed portfolio. */
const PORTFOLIO_CLOSED_CODE = 'portfolio_already_closed'

/**
 * `data` of a portfolio-endpoint envelope. These endpoints answer HTTP 200
 * for every outcome, so a business failure must fail the fetch here instead
 * of parsing as an empty profile.
 */
function portfolioEnvelopeData(
  label: string,
  url: string,
  envelope: unknown
): Record<string, unknown> {
  const code = isRecord(envelope) ? envelope.code : undefined
  if (code === PORTFOLIO_CLOSED_CODE) throw new UpstreamGoneError(410, url)
  if (code !== '200' || !isRecord(envelope) || !isRecord(envelope.data)) {
    throw new Error(`[bitget] ${label} returned a non-success API envelope (code=${String(code)})`)
  }
  return envelope.data
}

/**
 * CFD portfolio profile (public probe 2026-11-20). The trace family answers
 * CFD traders 30081, so the CFD board has its own endpoints keyed by the
 * board row's portfolioId (traders.meta.portfolio_id):
 *   details {portfolioId}                  identity + 跟单者 block; its
 *       traderAccountId is the board row's traderUid. An unknown or closed
 *       portfolio answers code portfolio_already_closed (performance still
 *       answers 200 with zeros and no maxDrawDown, so details is the gate).
 *   performance {portfolioId, cycleTime}   the window's 表现 block
 * One request returns one window: a trader's three windows cost one details
 * request (memoized per session) plus three performance requests.
 * cycleChartData {portfolioId, cycleTime} is not fetched: its roiRows/pnlRows
 * are the since-inception cumulative curve cut to the window (last point =
 * lifetime value, window value = last - first), not a window series.
 */
/**
 * The CFD portfolio a profile request reads. The board keeps one row per
 * trader per window, the best-ranked of the trader's portfolios
 * (identity_merge), so the window's board row names the portfolio ranked in
 * that window; traders.meta.portfolio_id is one id per trader (the last row
 * written, of any window) and is the fallback when no board row is given
 * (interactive and series paths). The details request below still refuses a
 * portfolio that belongs to another trader.
 */
export function cfdProfilePortfolioId(
  traderMeta: Record<string, unknown> | null | undefined,
  boardRow: Record<string, unknown> | null | undefined
): string | null {
  const ranked = boardRow?.portfolioId
  if ((typeof ranked === 'string' && ranked !== '') || typeof ranked === 'number') {
    return String(ranked)
  }
  return traderMeta?.portfolio_id ? String(traderMeta.portfolio_id) : null
}

/**
 * The UTA portfolio a futures profile request reads, or null for the trace
 * family (type 1, keyed by traderUid). A trader may lead a type 1
 * copy-trading account and a type 2 UTA portfolio; the board keeps the
 * best-ranked of them per window (identity_merge), so the window's board row
 * decides which account the profile reads and the profile's values belong to
 * the ranked row. traders.meta holds the last row written, of any window, and
 * is the fallback when no board row is given (interactive and series paths).
 */
export function futuresProfilePortfolioId(
  traderMeta: Record<string, unknown> | null | undefined,
  boardRow: Record<string, unknown> | null | undefined
): string | null {
  const rowType = boardRow ? Number(boardRow.type) : NaN
  if (rowType === 1) return null
  const ranked = boardRow?.portfolioId
  if (
    rowType === 2 &&
    ((typeof ranked === 'string' && ranked !== '') || typeof ranked === 'number')
  ) {
    return String(ranked)
  }
  return Number(traderMeta?.bitget_trader_type) === 2 && traderMeta?.portfolio_id
    ? String(traderMeta.portfolio_id)
    : null
}

async function getCfdProfile(
  session: FetchSession,
  fetcher: ReturnType<typeof pageFetcher>,
  exchangeTraderId: string,
  tf: RankingTimeframe,
  traderMeta: Record<string, unknown> | null | undefined,
  boardRow: Record<string, unknown> | null | undefined
): Promise<RawBundle> {
  const portfolioId = cfdProfilePortfolioId(traderMeta, boardRow)
  if (portfolioId === null) {
    throw new Error(`[bitget] CFD trader ${exchangeTraderId} has no portfolio_id in traders.meta`)
  }
  const post = (url: string, body: Record<string, unknown>) =>
    replayJson(session, fetcher, { url, method: 'POST', headers: UTA_HEADERS, body })

  const cfdDetails = await cachedDetailV2(
    session,
    `cfd:${portfolioId}:${exchangeTraderId}`,
    async () => {
      const envelope = await post(BITGET_CFD_PROFILE_URLS.details, { portfolioId })
      const data = portfolioEnvelopeData('CFD details', BITGET_CFD_PROFILE_URLS.details, envelope)
      // The evidence attempt is the trader's; the request is keyed by the
      // portfolio. Refuse a portfolio that belongs to another trader.
      if (data.traderAccountId !== exchangeTraderId) {
        throw new Error(
          `[bitget] CFD portfolio ${portfolioId} belongs to ${String(data.traderAccountId)}, ` +
            `not ${exchangeTraderId}`
        )
      }
      return envelope
    }
  )
  const cfdPerformance = await post(BITGET_CFD_PROFILE_URLS.performance, {
    portfolioId,
    cycleTime: tf,
  })
  portfolioEnvelopeData('CFD performance', BITGET_CFD_PROFILE_URLS.performance, cfdPerformance)

  // The page url is the performance request with the POST body's identity as
  // the query, so the profile capture manifest binds the portfolio and the
  // window it was fetched for (./profile-capture-contract.ts).
  const performanceUrl = new URL(BITGET_CFD_PROFILE_URLS.performance)
  performanceUrl.searchParams.set('portfolioId', portfolioId)
  performanceUrl.searchParams.set('cycleTime', String(tf))
  const fetchedAt = new Date().toISOString()
  return {
    pages: [
      {
        pageIndex: 1,
        payload: { cfdDetails, cfdPerformance, timeframe: tf },
        url: performanceUrl.toString(),
        fetchedAt,
      },
    ],
    fetchedAt,
  }
}

const bitgetAdapter: SourceAdapter = {
  slug: 'bitget',
  capabilities: {
    profile: true,
    positions: true, // POST public/traderPosition (1h-delayed for non-copiers)
    positionHistory: true, // POST trace/order/historyList (历史带单)
    orders: false,
    // 余额历史 no longer exists in the UTA profile UI (2026-06-11): all
    // balance/transfer endpoint candidates demand an auth token (00005).
    transfers: false,
    copiers: true, // POST trace/trader/followerList (top-50 only, PII rules apply)
  },

  /**
   * The record endpoints above (traderPosition, order/historyList,
   * trader/followerList) and the trace profile family (traderDetailPageV2,
   * cycleData) are the FUTURES copy-trading family. Asked for a spot or CFD
   * board trader they do not refuse: when the person also leads a futures
   * account they answer with that account (#1637, production rows read
   * 2026-12-18: bitget_spot open positions were `*_UMCBL` contracts with
   * leverage whose traderUserId was the same person's bitget_futures id, and
   * the spot trader's stored drawdown / trade counts / copier PnL equalled
   * that futures trader's). Such rows must never be stored or shown under the
   * spot or CFD source, so those boards expose none of these surfaces until
   * their own endpoints are wired. The CFD profile has its own mt5 endpoints
   * (getCfdProfile) and stays on.
   */
  supportsSurface(src, surface) {
    const board = src.meta.boardKey
    if (board !== 'spot' && board !== 'cfd') return true
    if (surface === 'positions' || surface === 'positionHistory' || surface === 'copiers') {
      return false
    }
    if (surface === 'profile') return board === 'cfd'
    return true
  },

  /**
   * bitget_futures has one contract per account kind, routed like getProfile
   * by the window's board row: bitget_futures-profile-capture@1 for a type 1
   * account (trace cycleData, #1408), bitget_futures_uta-profile-capture@1
   * for a type 2 UTA portfolio (uta/performance, #1584). Other bitget sources
   * keep their own (primary) contracts unchanged.
   */
  profileCaptureContractFor(src, traderMeta, boardRow) {
    if (src.slug !== 'bitget_futures') {
      return getProfileCaptureContract(src.slug)?.captureContract ?? null
    }
    return futuresProfilePortfolioId(traderMeta, boardRow) === null
      ? BITGET_FUTURES_PROFILE_CAPTURE.captureContract
      : BITGET_FUTURES_UTA_PROFILE_CAPTURE.captureContract
  },

  historyTerminalVerifier(src, kind) {
    return src.slug === 'bitget_futures' &&
      src.product_type === 'futures' &&
      kind === 'position_history' &&
      endpoint(src, 'positionHistory', BITGET_POSITION_HISTORY_URL) === BITGET_POSITION_HISTORY_URL
      ? bitgetPositionHistoryTerminalVerifier
      : null
  },

  async captureLeaderboard(session, src, timeframe, options) {
    options?.signal?.throwIfAborted()
    await warmSession(session, src)
    options?.signal?.throwIfAborted()
    // The UTA API 403s external requests (signed tm/dy-token headers) but
    // accepts same-origin in-page fetches without them — so replay runs
    // through pageFetcher. Rapid unsigned requests get silently served
    // EMPTY rows, which the paced gate's 2.5s budget avoids; an empty page
    // before the reported population ends the capture non-complete.
    const fetcher = pageFetcher(session)
    const boardKey = (src.meta.boardKey as string) ?? 'futures'
    const listUrl = endpoint(src, 'list', UTA_LIST_ENDPOINTS[boardKey])
    if (src.slug === 'bitget_futures') {
      return captureBitgetFuturesLeaderboard(session, src, timeframe, listUrl, options?.signal)
    }
    const pageSize = src.page_size ?? 30
    return captureReplayLeaderboard(
      { session, fetcher, src, label: 'bitget', signal: options?.signal },
      {
        buildRequest: (pageIndex) => ({
          url: listUrl,
          method: 'POST',
          headers: UTA_HEADERS,
          body: bitgetLeaderboardBody(pageIndex, pageSize, 0, timeframe),
        }),
        publicRequest: { body: BITGET_LEADERBOARD_PUBLIC_BODY },
        pageBinding: { location: 'body', path: ['pageNo'] },
        extractMeta: bitgetLeaderboardMeta,
        pageSize,
        exhaustion: exhaustionFor(src),
      }
    )
  },

  // bitget_futures is read as two signed_boundary segments (V4); the spot and
  // CFD boards are one page sequence each (V3).
  leaderboardAcquisitionContractFor(src) {
    return src.slug === 'bitget_futures'
      ? LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
      : ATTEMPT_BOUND_LEADERBOARD_ACQUISITION_CONTRACT
  },

  leaderboardPartitionIds(src) {
    if (src.slug !== 'bitget_futures') {
      throw new TypeError(`[bitget] ${src.slug} is not a partitioned board`)
    }
    return Object.keys(BITGET_FUTURES_SEGMENT_PARTITIONS)
  },

  leaderboardIdentityMerge(src) {
    return src.slug === 'bitget_cfd' || src.slug === 'bitget_futures'
      ? bitgetIdentityMergeExtras
      : null
  },

  async *listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage> {
    const capture = await bitgetAdapter.captureLeaderboard!(session, src, timeframe)
    yield* capture.parsePages
  },

  async getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe,
    traderMeta?: Record<string, unknown> | null,
    options?: ProfileFetchOptions
  ): Promise<RawBundle> {
    assertSourceSurfaceSupported(bitgetAdapter, src, 'profile')
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const tf = (timeframe === 0 ? 90 : timeframe) as RankingTimeframe

    if (src.meta.boardKey === 'cfd') {
      return getCfdProfile(session, fetcher, exchangeTraderId, tf, traderMeta, options?.boardRow)
    }

    // UTA portfolio traders (type=2): different endpoint family keyed by
    // portfolioId — the trace family rejects their traderUid with 30081.
    const portfolioId = futuresProfilePortfolioId(traderMeta, options?.boardRow)
    if (portfolioId !== null) {
      const detailsUrl = endpoint(src, 'utaDetails', `${UTA_BASE}/details`)
      const utaDetails = await cachedDetailV2(
        session,
        `uta:${portfolioId}:${exchangeTraderId}`,
        async () => {
          const envelope = await replayJson(session, fetcher, {
            url: detailsUrl,
            method: 'POST',
            headers: UTA_HEADERS,
            body: { portfolioId },
          })
          // The request is keyed by the portfolio, the profile (and its
          // evidence attempt) by the trader: refuse a portfolio whose details
          // name another trader. A non-success envelope carries no owner and
          // is parsed as before (no details block).
          if (
            isRecord(envelope) &&
            envelope.code === '200' &&
            isRecord(envelope.data) &&
            envelope.data.traderAccountId !== exchangeTraderId
          ) {
            throw new Error(
              `[bitget] UTA portfolio ${portfolioId} belongs to ` +
                `${String(envelope.data.traderAccountId)}, not ${exchangeTraderId}`
            )
          }
          return envelope
        }
      )
      const performanceUrl = endpoint(src, 'utaPerformance', BITGET_FUTURES_UTA_PERFORMANCE_URL)
      const utaPerformance = await replayJson(session, fetcher, {
        url: performanceUrl,
        method: 'POST',
        headers: UTA_HEADERS,
        body: { portfolioId, cycleTime: tf },
      })
      const utaChart = await replayJson(session, fetcher, {
        url: endpoint(src, 'utaChart', `${UTA_BASE}/cycleChartData`),
        method: 'POST',
        headers: UTA_HEADERS,
        body: { portfolioId, cycleTime: tf },
      })
      // The page url is the performance request with the POST body's identity
      // as the query, so the profile capture manifest binds the portfolio and
      // the window it was fetched for (./futures-uta-profile-capture-contract.ts).
      const performancePageUrl = new URL(performanceUrl)
      performancePageUrl.searchParams.set('portfolioId', portfolioId)
      performancePageUrl.searchParams.set('cycleTime', String(tf))
      const fetchedAt = new Date().toISOString()
      return {
        pages: [
          {
            pageIndex: 1,
            payload: { utaDetails, utaPerformance, utaChart, timeframe: tf },
            url: performancePageUrl.toString(),
            fetchedAt,
          },
        ],
        fetchedAt,
      }
    }

    // Futures family only. Public probes 2026-11-17 / 2026-11-20: spot board
    // traders (type 1, with a portfolioId) get detailV2 code 30081 ("not a
    // futures expert") and a cycleData success envelope whose statisticsDTO is
    // null. The spot trader page reads /v1/trace/spot/public/uta/{details,
    // performance,cycleChartData} instead, but neither that page nor its
    // performance response carries a drawdown for any window, and the board
    // row has none either: bitget_spot has no exchange-provided drawdown, so it
    // has no profile capture contract (./profile-capture-contract.ts).
    const detailUrl = endpoint(src, 'profile', `${BASE}/traderDetailPageV2`)
    const cycleUrl = endpoint(src, 'cycleData', BITGET_FUTURES_CYCLE_DATA_URL)

    // detailV2 is timeframe-independent — fetch once per (session, trader)
    // and reuse across the 3 TF calls Tier-B makes back to back.
    const detailV2 = await cachedDetailV2(session, exchangeTraderId, () =>
      replayJson(session, fetcher, {
        url: detailUrl,
        method: 'POST',
        headers: UTA_HEADERS,
        body: { traderUid: exchangeTraderId },
      })
    )
    const cycleData = await replayJson(session, fetcher, {
      url: cycleUrl,
      method: 'POST',
      headers: UTA_HEADERS,
      body: { triggerUserId: exchangeTraderId, cycleTime: tf },
    })

    // The page url is the cycleData request with the POST body's identity as
    // the query, so the profile capture manifest binds the trader and the
    // window it was fetched for (./futures-profile-capture-contract.ts).
    const cyclePageUrl = new URL(cycleUrl)
    cyclePageUrl.searchParams.set('triggerUserId', exchangeTraderId)
    cyclePageUrl.searchParams.set('cycleTime', String(tf))
    const fetchedAt = new Date().toISOString()
    return {
      pages: [
        {
          pageIndex: 1,
          payload: { detailV2, cycleData, timeframe: tf },
          url: cyclePageUrl.toString(),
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
    assertSourceSurfaceSupported(bitgetAdapter, src, 'positions')
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const url = endpoint(src, 'positions', `${BASE}/traderPosition`)
    const payload = await replayJson(session, fetcher, {
      url,
      method: 'POST',
      headers: UTA_HEADERS,
      body: { traderUid: exchangeTraderId },
    })
    const fetchedAt = new Date().toISOString()
    return { pages: [{ pageIndex: 1, payload, url, fetchedAt }], fetchedAt }
  },

  /**
   * Incremental history pages, newest→oldest (spec §2.3).
   *   position_history: POST trace/order/historyList (sorted by closeTime
   *     desc) — stops on cursor overlap (oldest closeTime ≤ stored cursor).
   *   copiers: POST trace/trader/followerList — small (top-50), always full.
   * NOT replayPaged: its completeness assertion treats an early cursor stop
   * as a truncated crawl; incremental stops are the point here.
   */
  async *getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null
  ): AsyncGenerator<RawPage, HistoryTerminalClaim, void> {
    if (kind !== 'position_history' && kind !== 'copiers') {
      throw new Error(`[bitget] history surface ${kind} not supported`)
    }
    assertSourceSurfaceSupported(
      bitgetAdapter,
      src,
      kind === 'position_history' ? 'positionHistory' : 'copiers'
    )
    await warmSession(session, src)
    const fetcher = pageFetcher(session)
    const url =
      kind === 'position_history'
        ? endpoint(src, 'positionHistory', BITGET_POSITION_HISTORY_URL)
        : endpoint(src, 'copiers', `${TRACE_BASE}/trader/followerList`)
    const pageSize = kind === 'copiers' ? 10 : 20
    // First-sight backfill depth cap (configurable per source); incremental
    // runs stop on cursor overlap long before hitting it.
    const maxPages = Number(src.meta.history_max_pages ?? 25) || 25
    const cursorMs = cursor ? Date.parse(cursor) : NaN

    for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
      const request = { pageNo, pageSize, traderUid: exchangeTraderId }
      const payload = await replayJson(session, fetcher, {
        url,
        method: 'POST',
        headers: UTA_HEADERS,
        body: request,
      })
      yield {
        pageIndex: pageNo,
        payload: {
          contract: BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT,
          historyTraderIdentity: exchangeTraderId,
          request,
          response: payload,
        },
        url,
        fetchedAt: new Date().toISOString(),
      }

      if (!isRecord(payload) || payload.code !== '00000') {
        throw new Error(`[bitget] ${kind} returned a non-success API envelope`)
      }
      if (!isRecord(payload.data)) {
        throw new Error(`[bitget] ${kind} returned a malformed rows envelope`)
      }
      const data = payload.data
      const rawRows = data.rows
      if (!Array.isArray(rawRows)) {
        throw new Error(`[bitget] ${kind} returned a malformed rows envelope`)
      }
      if (!rawRows.every(isRecord) || rawRows.length > pageSize) {
        throw new Error(`[bitget] ${kind} returned an invalid history page`)
      }
      const rows = rawRows.filter(isRecord)
      if (
        data.nextFlag !== undefined &&
        data.nextFlag !== null &&
        typeof data.nextFlag !== 'boolean'
      ) {
        throw new Error(`[bitget] ${kind} returned an invalid nextFlag`)
      }
      if (data.nextFlag === false) return historyTerminalClaim('reported_end', pageNo)
      if (rows.length < pageSize && data.nextFlag === true) {
        throw new Error(`[bitget] ${kind} short page still claims continuation`)
      }
      if (rows.length === 0) return historyTerminalClaim('empty_page', pageNo)
      if (rows.length < pageSize) return historyTerminalClaim('short_page', pageNo)
      if (kind === 'position_history' && Number.isFinite(cursorMs)) {
        const closeTimes = rows
          .map((row) => Number(row.closeTime))
          .filter((closeTime) => Number.isFinite(closeTime) && closeTime > 0)
        // Overlap reached: this page already dips into stored history.
        if (closeTimes.length > 0 && Math.min(...closeTimes) <= cursorMs) {
          return historyTerminalClaim('cursor_overlap', pageNo)
        }
      }
    }
    if (kind === 'position_history')
      throw new PositionHistoryPageCapReachedError(src.slug, maxPages)
    throw new Error(`[bitget] ${kind} reached page cap ${maxPages} without terminal proof`)
  },

  parseLeaderboard: parseBitgetLeaderboardPage,
  parseProfile: parseBitgetProfile,

  parsePositions: parseBitgetPositions,

  parseHistory: parseBitgetHistory,
}

registerAdapter(bitgetAdapter)

export { bitgetAdapter }
