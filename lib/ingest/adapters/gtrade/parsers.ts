/**
 * gTrade (Gains Network) pure parsers (spec §7 #34, §11.20).
 *
 * Inputs are the composite RAW payloads the adapter stores:
 *   leaderboard page: { timeframe, rows, reportedTotal } — rows are the TF
 *     key ("7"/"30"/"90") of backend-global /api/leaderboard/all
 *   profile bundle:   { stats, timeframe, tradesSnapshot } — lifetime stats
 *     + replayable trades-table pages (newest→oldest), from which ALL per-TF
 *     aggregation is computed after proving that window complete
 *   history (orders): one trades-table page verbatim
 *
 * Unit ground truth (verified live 2026-06-12):
 *   - board total_pnl = Σ pnl_net of realized rows in window EXACTLY;
 *     count = realized-row count; count_win = pnl_net > 0 rows
 *   - realized rows are those with pnl_net ≠ 0 (TradeClosedMarket,
 *     TradeClosedLIQ, partial TradePosSizeDecrease)
 *   - pnl_net is in COLLATERAL units → × collateralPriceUsd for USD
 *     (board total_pnl_usd applies the same conversion)
 *   - the board itself exposes no capital basis (headline ROI stays NULL),
 *     but gTrade is isolated-margin: every trades-table row carries `size`,
 *     the position's collateral AFTER that action, in collateral units
 *     (verified 2026-12-05 over 35,933 public rows of 58 board wallets:
 *     size and collateralPriceUsd present on every row, size equal to
 *     meta.newCollateralAmount on all 8,308 rows that carry it)
 *   - profile ROI is therefore DERIVED BY US (owner decision 2026-12-05,
 *     issue #958): window realized net PnL ÷ peak open collateral in the
 *     window, roi_basis 'peak_open_collateral_usd' — the same meaning as
 *     GMX's max_capital_usd. It is never an exchange-provided value.
 */

import type {
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedOrderRow,
  ParsedPosition,
  ParsedProfile,
  RankingTimeframe,
} from '../../core/types'
import { ratiosFromCumulativePnl } from '../../core/series-risk'
import { createHash } from 'crypto'
import { replayGtradeTradesSnapshot } from './trades-fetch'

function dedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

type Dict = Record<string, unknown>

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function winRatePct(row: Dict): number | null {
  const wins = num(row.count_win)
  const total = num(row.count)
  if (wins === null || total === null || total <= 0) return null
  return Math.min((wins / total) * 100, 100)
}

/** A non-negative integer count, else null. */
function positionCount(value: unknown): number | null {
  const n = num(value)
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
}

// ── Leaderboard ──

/** Lineage of the board PnL in a verbatim /api/leaderboard/{window} response. */
export const GTRADE_BOARD_PNL_FIELD_PATH = '[].total_pnl_usd'

/**
 * Two leaderboard RAW shapes:
 *   - the verbatim attempt-bound page: /api/leaderboard/{window} answers the
 *     window's board as a bare JSON array, already in board order (USD PnL
 *     desc); rank is the upstream slot, kept when a row has no identity;
 *   - the legacy composite page { timeframe, rows, reportedTotal } of
 *     /api/leaderboard/all, still parsed for stored RAW replays.
 * PnL is total_pnl_usd only: total_pnl is in collateral units (DAI, USDC or
 * ETH), not USD, so it is no fallback.
 */
export function parseGtradeLeaderboardPage(raw: unknown, _ctx: ParseCtx): ParsedLeaderboardPage {
  const verbatim = Array.isArray(raw)
  const payload = (verbatim ? {} : (raw ?? {})) as { rows?: unknown; reportedTotal?: unknown }
  const items: unknown[] = verbatim
    ? (raw as unknown[])
    : Array.isArray(payload.rows)
      ? payload.rows
      : []

  const rows: ParsedLeaderboardRow[] = []
  for (const [itemIndex, value] of items.entries()) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
    const item = value as Dict
    const address = String(item.address ?? '')
      .trim()
      .toLowerCase()
    if (!address.startsWith('0x')) continue // no identity → cannot publish

    const headlinePnl = num(item.total_pnl_usd)
    rows.push({
      exchangeTraderId: address,
      // verbatim: the upstream slot; legacy: chunk-local (tier-a re-anchors)
      rank: verbatim ? itemIndex + 1 : rows.length + 1,
      nickname: null, // on-chain — no names on the board (spec §11.20)
      avatarUrlOrigin: null,
      walletAddress: address, // spec §1.4 on-chain identity
      traderKind: 'human',
      botStrategy: null,
      headlineRoi: null, // no capital basis exposed → NULL collapses in UI
      headlinePnl,
      headlineWinRate: winRatePct(item),
      // The window's closed trades and winners, the indexer's own fields
      // (count = count_win + count_loss on every row); winRatePct reads the same
      // pair, so a published win rate always has its trade count beside it.
      headlineTotalPositions: positionCount(item.count),
      headlineWinPositions: positionCount(item.count_win),
      ...(verbatim && headlinePnl !== null
        ? { headlineMetricSources: { pnl: { fieldPath: GTRADE_BOARD_PNL_FIELD_PATH } } }
        : {}),
      traderMeta: null,
      raw: item, // count/avg_win/avg_loss/total_pnl verbatim (spec §3)
    })
  }

  return { rows, reportedTotal: verbatim ? null : num(payload.reportedTotal) }
}

// ── Profile (aggregated from the trades table, spec §11.20) ──

interface TradeRow extends Dict {
  date?: unknown
  pnl_net?: unknown
  collateralPriceUsd?: unknown
}

const DAY_MS = 86_400_000

/** A trade row's realized USD PnL (0 for non-realizing actions). */
function realizedUsd(row: TradeRow): number {
  const pnlNet = num(row.pnl_net)
  if (pnlNet === null) throw new Error('[gtrade] history row has an invalid pnl_net')
  if (pnlNet === 0) return 0
  const px = num(row.collateralPriceUsd)
  if (px === null || px <= 0) {
    throw new Error('[gtrade] history realized PnL is missing collateralPriceUsd')
  }
  return pnlNet * px
}

function positionKey(row: TradeRow): string | null {
  const pair = typeof row.pair === 'string' ? row.pair : null
  const tradeIndex = num((row as Dict).tradeIndex)
  return pair === null || tradeIndex === null ? null : `${pair}#${tradeIndex}`
}

/** Lineage label of the ROI this parser derives (never exchange-provided). */
export const GTRADE_ROI_BASIS = 'peak_open_collateral_usd'

const ROI_PCT_CLAMP = 10_000

/** Actions whose row never carries collateralDelta: collateral is unchanged by them. */
const COLLATERAL_NEUTRAL_ACTIONS = new Set(['TradePosPnlRealized', 'TradeNegPnlRealized'])
/** Actions that change a live position's collateral and report the change. */
const COLLATERAL_DELTA_ACTIONS = new Set([
  'TradePosSizeIncrease',
  'TradePosSizeDecrease',
  'TradeLeverageUpdate',
])

function isOpenAction(action: unknown): boolean {
  return action === 'TradeOpenedMarket' || action === 'TradeOpenedLimit'
}

function isCloseAction(action: unknown): boolean {
  return (
    action === 'TradeClosedMarket' ||
    action === 'TradeClosedLIQ' ||
    action === 'TradeClosedTP' ||
    action === 'TradeClosedSL'
  )
}

export type GtradeCapitalBasis =
  | { ok: true; peakUsd: number; openingUsd: number; inferredOpeningPositions: number }
  | { ok: false; reason: string }

/**
 * Peak open collateral (USD) inside [windowStart, as-of]: the largest sum, at
 * any moment of the window, of the collateral of every open position.
 *
 * `size` is a position's collateral after the row's action (on a close row: the
 * collateral held going into the close), so the replay revalues the position
 * at every row's own USD price and clears it after a close. Rows older than
 * windowStart only establish the opening state. A position whose first fetched
 * row is not its open was opened before the fetched horizon: its collateral
 * before that row is `size` (close, or a collateral-neutral action) or
 * `size − collateralDelta` (resize), and it is held from the start. Positions
 * opened before the horizon with no row at all inside it are invisible and
 * contribute nothing; they also realize no PnL in the window.
 *
 * Anything the replay cannot account for (unknown action, missing size, price
 * or delta) fails the whole basis instead of guessing.
 */
export function gtradePeakOpenCollateralUsd(
  rows: readonly unknown[],
  windowStartMs: number
): GtradeCapitalBasis {
  type Event = {
    seq: number
    ts: number
    key: string
    row: Dict
    px: number
    size: number
  }
  const events: Event[] = []
  for (const candidate of rows) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return { ok: false, reason: 'invalid_row' }
    }
    const row = candidate as Dict
    const id = num(row.id)
    const ts = typeof row.date === 'string' ? Date.parse(row.date) : Number.NaN
    const pair = typeof row.pair === 'string' ? row.pair : null
    const tradeIndex = num(row.tradeIndex)
    const collateralIndex = num(row.collateralIndex)
    if (id === null || !Number.isFinite(ts) || pair === null || tradeIndex === null) {
      return { ok: false, reason: 'missing_position_identity' }
    }
    const action = row.action
    if (
      !isOpenAction(action) &&
      !isCloseAction(action) &&
      !(typeof action === 'string' && COLLATERAL_NEUTRAL_ACTIONS.has(action)) &&
      !(typeof action === 'string' && COLLATERAL_DELTA_ACTIONS.has(action))
    ) {
      return { ok: false, reason: 'unknown_action' }
    }
    const size = num(row.size)
    if (size === null || size < 0) return { ok: false, reason: 'missing_collateral_size' }
    const px = num(row.collateralPriceUsd)
    if (px === null || px <= 0) return { ok: false, reason: 'missing_collateral_price_usd' }
    events.push({
      seq: events.length,
      ts,
      key: `${pair}#${collateralIndex ?? ''}#${tradeIndex}`,
      row,
      px,
      size,
    })
  }
  // Oldest first. The endpoint lists rows newest first by date and its ids are
  // not monotonic in date (#1189), so the replay orders by time and, inside
  // one second, by the reverse of the order the rows were answered in. For a
  // list whose ids fall strictly (the only lists the id-order check used to
  // let through) this is the id order the replay used before, so no ROI that
  // was ever computed changes.
  events.sort((a, b) => a.ts - b.ts || b.seq - a.seq)

  const open = new Map<string, number>()
  const seen = new Set<string>()
  let inferredOpeningPositions = 0
  // Positions opened before the fetched horizon are held from its start.
  for (const event of events) {
    if (seen.has(event.key)) continue
    seen.add(event.key)
    const action = event.row.action as string
    if (isOpenAction(action)) continue
    let before: number
    if (isCloseAction(action) || COLLATERAL_NEUTRAL_ACTIONS.has(action)) {
      before = event.size
    } else {
      const delta = num(event.row.collateralDelta)
      if (delta === null) return { ok: false, reason: 'missing_collateral_delta' }
      before = event.size - delta
    }
    if (before < 0) return { ok: false, reason: 'negative_opening_collateral' }
    open.set(event.key, before * event.px)
    inferredOpeningPositions += 1
  }

  const total = () => {
    let sum = 0
    for (const usd of open.values()) sum += usd
    return sum
  }
  // Every row revalues its position at the row's own USD price. A close row's
  // `size` is the collateral still held going into the close, so it is counted
  // at the close price before the position leaves the book.
  const settle = (event: Event) => {
    if (isCloseAction(event.row.action)) open.delete(event.key)
  }

  let index = 0
  for (; index < events.length && events[index].ts < windowStartMs; index += 1) {
    open.set(events[index].key, events[index].size * events[index].px)
    settle(events[index])
  }
  const openingUsd = total()
  let peakUsd = openingUsd
  for (; index < events.length; index += 1) {
    open.set(events[index].key, events[index].size * events[index].px)
    peakUsd = Math.max(peakUsd, total())
    settle(events[index])
  }
  return { ok: true, peakUsd, openingUsd, inferredOpeningPositions }
}

/** Closed positions newer than cursor whose opening event is not in the rows. */
export function unmatchedGtradeCloseKeys(rows: unknown[], cursor: string | null): string[] {
  const cursorMs = cursor === null ? Number.NEGATIVE_INFINITY : Date.parse(cursor)
  if (cursor !== null && !Number.isFinite(cursorMs)) {
    throw new Error('[gtrade] invalid position history cursor')
  }
  const opened = new Set<string>()
  const closed = new Set<string>()
  for (const candidate of rows) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const row = candidate as TradeRow
    const key = positionKey(row)
    if (isOpenAction(row.action) && key !== null) opened.add(key)
    if (!isCloseAction(row.action)) continue
    const closedAt = typeof row.date === 'string' ? Date.parse(row.date) : Number.NaN
    if (!Number.isFinite(closedAt) || key === null) {
      closed.add('[invalid-close]')
    } else if (closedAt > cursorMs) {
      closed.add(key)
    }
  }
  return [...closed].filter((key) => !opened.has(key)).sort()
}

/**
 * Profile = lifetime stats endpoint + window aggregation over the trades
 * table (the verified board semantics, see header). Daily-bucketed
 * cumulative PnL series comes from the same rows.
 */
export function parseGtradeProfile(raw: unknown, ctx: ParseCtx): ParsedProfile {
  const payload = (raw ?? {}) as {
    stats?: unknown
    trades?: unknown
    tradesSnapshot?: unknown
    tradesFetchState?: unknown
    tradesFetchReason?: unknown
    timeframe?: unknown
  }
  const tfNum = num(payload.timeframe) ?? 30
  const normalizedTf = tfNum === 0 ? 90 : tfNum
  if (normalizedTf !== 7 && normalizedTf !== 30 && normalizedTf !== 90) {
    throw new Error('[gtrade] invalid profile timeframe')
  }
  const tf = normalizedTf as RankingTimeframe
  const lifetime = (payload.stats ?? null) as Dict | null
  const replay = replayGtradeTradesSnapshot(payload.tradesSnapshot)
  const hasSnapshot = payload.tradesSnapshot !== undefined && payload.tradesSnapshot !== null
  const asOfTimeMs = replay.asOfTimeMs
  const asOf = asOfTimeMs === null ? ctx.scrapedAt : new Date(asOfTimeMs).toISOString()
  const windowStart = asOfTimeMs === null ? null : asOfTimeMs - tf * DAY_MS
  const windowCovered =
    windowStart !== null &&
    replay.exhausted &&
    replay.startTimeMs !== null &&
    replay.startTimeMs <= windowStart

  let metricsComplete = windowCovered
  let incompleteReason: string | null = null
  if (!hasSnapshot) {
    incompleteReason = payload.trades !== undefined ? 'legacy_unverified' : 'missing_snapshot'
    metricsComplete = false
  } else if (replay.stopReason === 'invalid_snapshot') {
    incompleteReason = 'invalid_snapshot'
    metricsComplete = false
  } else if (!windowCovered) {
    incompleteReason = 'window_prefix_not_covered'
    metricsComplete = false
  }

  let pnl = 0
  let wins = 0
  let closes = 0
  const daily = new Map<string, number>()
  if (metricsComplete && windowStart !== null) {
    for (const row of replay.trades as TradeRow[]) {
      const ts = typeof row.date === 'string' ? Date.parse(row.date) : NaN
      if (!Number.isFinite(ts) || ts < windowStart) continue
      const pnlNet = num(row.pnl_net)
      if (pnlNet === null) {
        metricsComplete = false
        incompleteReason = 'invalid_pnl_net'
        break
      }
      if (pnlNet === 0) continue
      const collateralPriceUsd = num(row.collateralPriceUsd)
      if (collateralPriceUsd === null || collateralPriceUsd <= 0) {
        metricsComplete = false
        incompleteReason = 'missing_collateral_price_usd'
        break
      }
      const usd = pnlNet * collateralPriceUsd
      pnl += usd
      closes += 1
      if (usd > 0) wins += 1
      const day = new Date(ts).toISOString().slice(0, 10)
      daily.set(day, (daily.get(day) ?? 0) + usd)
    }
  }

  // Daily-bucketed cumulative realized-PnL curve (shared by the series block
  // and Tier-0 risk derivation below).
  const cumPoints: Array<{ ts: string; value: number }> = []
  if (metricsComplete) {
    const days = [...daily.entries()].sort(([a], [b]) => a.localeCompare(b))
    let cum = 0
    for (const [day, value] of days) {
      cum += value
      cumPoints.push({ ts: `${day}T00:00:00.000Z`, value: cum })
    }
  }

  // ROI derived by us on peak open collateral (see header and #958). A basis
  // the replay cannot fully account for, or a zero basis, leaves ROI NULL.
  const basis: GtradeCapitalBasis =
    metricsComplete && windowStart !== null
      ? gtradePeakOpenCollateralUsd(replay.trades, windowStart)
      : { ok: false, reason: incompleteReason ?? 'window_metrics_incomplete' }
  let roi: number | null = null
  let roiIncompleteReason: string | null = null
  if (!basis.ok) roiIncompleteReason = basis.reason
  else if (!(basis.peakUsd > 0)) roiIncompleteReason = 'zero_capital_basis'
  else roi = Math.max(-ROI_PCT_CLAMP, Math.min(ROI_PCT_CLAMP, (pnl / basis.peakUsd) * 100))
  const roiExtras: Record<string, unknown> = {
    gtrade_roi_incomplete_reason: roiIncompleteReason,
    ...(basis.ok
      ? {
          gtrade_peak_open_collateral_usd: basis.peakUsd,
          gtrade_opening_collateral_usd: basis.openingUsd,
          gtrade_inferred_opening_positions: basis.inferredOpeningPositions,
        }
      : {}),
    ...(roi === null
      ? {}
      : {
          roi_basis: GTRADE_ROI_BASIS,
          roi_source: 'derived_by_arena',
          pnl_includes_unrealized: false,
        }),
  }

  // Tier-0 base-free risk: Sharpe/Sortino need no capital base, because a
  // constant base cancels out of mean/std (see series-risk.ts). A percentage
  // MDD needs an equity curve gTrade does not expose, so MDD stays NULL.
  // daily-approx provenance.
  const ratios = metricsComplete
    ? ratiosFromCumulativePnl(cumPoints)
    : { sharpe: null, sortino: null, samples: 0 }
  const riskExtras: Record<string, unknown> =
    ratios.sharpe !== null || ratios.sortino !== null
      ? { risk_derivation: 'daily-approx', risk_samples: ratios.samples, sortino: ratios.sortino }
      : {}

  const stats: ParsedProfile['stats'] = [
    {
      timeframe: tf,
      asOf,
      roi, // derived by us: realized net PnL ÷ peak open collateral (#958)
      pnl: metricsComplete ? pnl : null,
      sharpe: metricsComplete ? ratios.sharpe : null,
      mdd: null, // needs a real equity base gTrade doesn't expose → honest NULL
      winRate: metricsComplete && closes > 0 ? (wins / closes) * 100 : null,
      winPositions: metricsComplete ? wins : null,
      totalPositions: metricsComplete ? closes : null,
      copierPnl: null, // DEX — no copy trading
      copierCount: null,
      aum: null,
      volume: null, // per-TF volume not derivable honestly; lifetime in extras
      profitShareRate: null,
      holdingDurationAvgHours: null,
      tradingPreferences: null,
      extras: {
        profile_window_metrics_complete: metricsComplete,
        profile_window_metrics_incomplete_reason: metricsComplete ? null : incompleteReason,
        gtrade_trades_incomplete_reason: metricsComplete ? null : incompleteReason,
        gtrade_trades_fetch_state:
          typeof payload.tradesFetchState === 'string' ? payload.tradesFetchState : null,
        gtrade_trades_fetch_reason:
          typeof payload.tradesFetchReason === 'string' ? payload.tradesFetchReason : null,
        gtrade_trades_replay_stop_reason: replay.stopReason,
        gtrade_trades_valid_pages: replay.validPageCount,
        gtrade_trades_raw_pages: replay.rawPageCount,
        gtrade_trades_duplicate_rows: replay.duplicateRowCount,
        gtrade_trades_exhausted: replay.exhausted,
        gtrade_trades_window_start:
          windowStart === null ? null : new Date(windowStart).toISOString(),
        gtrade_trades_oldest_event:
          replay.oldestTimeMs === null ? null : new Date(replay.oldestTimeMs).toISOString(),
        ...(metricsComplete ? { pnl_basis: 'sum_pnl_net_usd', ...riskExtras } : {}),
        ...roiExtras,
        lifetime_volume: lifetime ? num(lifetime.totalVolume) : null,
        lifetime_trades: lifetime ? num(lifetime.totalTrades) : null,
        lifetime_win_rate: lifetime ? num(lifetime.winRate) : null,
        thirty_day_volume: lifetime ? num(lifetime.thirtyDayVolume) : null,
      },
    },
  ]

  const series: ParsedProfile['series'] = []
  if (metricsComplete && cumPoints.length > 0) {
    series.push({
      timeframe: tf,
      metric: 'pnl', // window-cumulative realized PnL, daily buckets
      points: cumPoints,
    })
  }

  return {
    stats,
    series,
    replaceSeries: [{ timeframe: tf, metrics: ['pnl'] }],
    nickname: null,
    avatarUrlOrigin: null,
  }
}

/**
 * `gtrade-peak-open-collateral-roi@1` (profile capture derivation, #1000):
 * the window ROI the profile parser stores, recomputed from one profile
 * bundle for the attempt's timeframe. Pure: the window is anchored on the
 * bundle's own trades as-of instant, never on the clock. NULL when the bundle
 * does not determine the value (incomplete trades window, unaccountable or
 * zero capital basis).
 *
 * Registered and versioned: a value it has returned for a bundle never
 * changes. A different algorithm is a new `@<n>` with its own registration;
 * the golden test in __tests__/profile-capture-contract.test.ts pins @1.
 * #1189 corrected the page-order check of the trades evidence (date order, not
 * id order): bundles @1 could not determine (NULL, never attested) can now be
 * determined; every bundle that had a value keeps it (roi-basis.test.ts).
 */
export function gtradePeakOpenCollateralRoiV1(
  payload: unknown,
  timeframe: RankingTimeframe
): number | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null
  const profile = parseGtradeProfile(
    { ...(payload as Dict), timeframe },
    {
      sourceSlug: 'gtrade',
      currency: 'USDC',
      tfLabelMap: {},
      // Only a fallback as-of label for a bundle without a trades snapshot,
      // whose ROI is NULL anyway.
      scrapedAt: '1970-01-01T00:00:00.000Z',
      meta: {},
    }
  )
  const block = profile.stats.find((stats) => stats.timeframe === timeframe)
  return block?.roi ?? null
}

// ── Positions ──

/** Open positions need trading-variables pair-index mapping + 1e10/1e18
 *  on-chain scaling — deliberately out of v1 (capabilities.positions=false;
 *  spec §11.20 only lists the trades table). */
export function parseGtradePositions(_raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  throw new Error('[gtrade] positions surface not supported')
}

// ── Histories (orders = the trades table) ──

/**
 * One trades-table page → order records. dedupeHash = the source's own
 * row id (also the pagination cursor; unique, not monotonic in date).
 */
export function parseGtradeHistory(
  raw: unknown,
  kind: HistoryKind,
  _ctx: ParseCtx
): ParsedHistoryRow[] {
  if (kind !== 'orders' && kind !== 'position_history') {
    throw new Error(`[gtrade] history surface ${kind} not supported`)
  }
  const payload = (raw ?? {}) as { data?: unknown; tradesSnapshot?: unknown }
  const rows = Array.isArray(payload.data)
    ? (payload.data as TradeRow[])
    : (replayGtradeTradesSnapshot(payload.tradesSnapshot).trades as TradeRow[])
  if (kind === 'position_history') return gtradePositionHistory(rows)

  const out: ParsedOrderRow[] = []
  for (const row of rows) {
    const ts = typeof row.date === 'string' ? row.date : null
    const id = num(row.id)
    if (ts === null || id === null) continue
    out.push({
      kind: 'orders',
      ts,
      orderKind: typeof row.action === 'string' ? row.action : null,
      symbol: typeof row.pair === 'string' ? row.pair : null,
      side: row.long === 1 || row.long === true ? 'long' : 'short',
      price: num(row.price),
      qty: num(row.size),
      dedupeHash: String(id),
      raw: row,
    })
  }
  return out
}

/**
 * M3-3b (DEX Tier-1, 链上重组): rebuild closed positions from the flat trades
 * table. Actions carrying the same `pair + tradeIndex` belong to ONE position
 * (verified on the live fixture: open/increase/decrease/close all share it).
 * A row is emitted only for COMPLETE pairs — an open (market or limit) AND a
 * close (market, TP, SL or liquidation) both inside the fetched window — so
 * entry/exit are honest, never guessed. A close without its open (opened
 * before the fetched horizon, or an open the indexer never recorded, #1355)
 * is left out, not reconstructed. Realized PnL sums every realizing action in the group
 * (partial decreases realize too — the same identity the board reconciles on).
 */
function gtradePositionHistory(rows: TradeRow[]): ParsedHistoryRow[] {
  type G = { open?: TradeRow; close?: TradeRow; realized: number; all: TradeRow[] }
  const groups = new Map<string, G>()
  for (const row of rows) {
    const key = positionKey(row)
    if (key === null) continue
    let g = groups.get(key)
    if (!g) {
      g = { realized: 0, all: [] }
      groups.set(key, g)
    }
    g.all.push(row)
    g.realized += realizedUsd(row)
    if (isOpenAction(row.action)) g.open = row
    if (isCloseAction(row.action)) g.close = row
  }

  const out: ParsedHistoryRow[] = []
  for (const [key, g] of groups) {
    if (!g.open || !g.close) continue // incomplete pair — open outside the window
    const openedAt = typeof g.open.date === 'string' ? g.open.date : null
    const closedAt = typeof g.close.date === 'string' ? g.close.date : null
    if (openedAt === null || closedAt === null) continue
    const addr = typeof (g.open as Dict).address === 'string' ? (g.open as Dict).address : ''
    out.push({
      kind: 'position_history',
      openedAt,
      closedAt,
      symbol: key.split('#')[0],
      side: g.open.long === 1 || g.open.long === true ? 'long' : 'short',
      leverage: num(g.open.leverage),
      size: num(g.open.size),
      entryPrice: num(g.open.price),
      exitPrice: num(g.close.price),
      realizedPnl: Math.round(g.realized * 1e6) / 1e6,
      dedupeHash: dedupeHash('gtrade_ph', addr, key, g.close.id),
      raw: { open: g.open, close: g.close, actions: g.all.length },
    })
  }
  return out
}
