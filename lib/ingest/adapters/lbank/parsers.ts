/**
 * LBank Futures copy-trading pure parsers — spec §7 #37 / §11.22.
 * Currency is USDT (sources.currency).
 *
 * Number conventions (verified by live capture 2026-06-11): numerics are
 * STRINGS and rates are ALREADY PERCENT ("5.71" = 5.71%, drawDown "14.21" =
 * 14.21%) — unlike every other batch-1 source's fractions; num() passes
 * them through, no ×100. Board/chart epochs are MS; position/history
 * endpoints use SECONDS (string) epochs.
 *
 * Board model (spec §11.22 — 7/30 only; 14D/180D labels IGNORED):
 * GET trader/stat/v1/getAll?…&topFlag=0&sortField={rankingValue|owRankingValue}
 * → { data: { total, pages, records } }. The sortField prefix selects the
 * window AND re-computes the s*-prefixed "selected" fields server-side
 * (verified: sprofitRate 5.71→6.28 switching rankingValue→owRankingValue):
 *   s*  = selected window (sprofitRate/sprofit/swinRate/sfollowerIncome,
 *         drawDown)            ← headline source
 *   om* = one-month fixed copies; bare profitRate/profit/winRate = all-time
 * topFlag=1 is the curated "Top Lead traders" carousel — never crawled.
 *
 * Profile endpoints (base www.lbank.com/lbk-api/futures-follow-center/trader):
 *   stat/v1/{openId}/head/info               identity + bio + slots
 *   stat/v1/get?type={1w,1m,all}&traderId=   Performance block per window
 *   stat/v1/queryProfitRate (POST {openId, periodType})  PnL% chart
 *     (.profitRateSum = cumulative), queryProfit (cumulative PnL),
 *     queryTradeVolume (vol bars), queryTradePreference (token donut)
 *     periodType: 1=24h, 2=7d, 4=30d (3/5 = ignored 14d/180d)
 *   trade/v1/positions/{openId}              current lead positions
 *   stat/v1/position/history?…&startTime&endTime (SECONDS)  closed positions
 *   stat/v1/followers?current&size&traderId  copy traders (PII)
 *
 * posiDirection VERIFIED 2026-07-03 against real closed-position P&L (open vs
 * close price sign): 0 = LONG, 1 = SHORT (`direction` is the inverse). See
 * lbankSide(). Previously left null, which crashed positions_current (NOT NULL
 * side) → lbank had 0 open positions served.
 */

import { createHash } from 'crypto'
import type {
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedPosition,
  ParsedProfile,
  ParsedStats,
  Timeframe,
} from '../../core/types'
import { parseLbankCopiersV1 } from './copier-parser-v1'

type Dict = Record<string, unknown>

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function int(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n)
}

/** Board/chart epochs are MILLISECONDS. */
function isoMs(msEpoch: unknown): string | null {
  const n = num(msEpoch)
  return n === null || n <= 0 ? null : new Date(n).toISOString()
}

/** Position/history epochs are SECONDS (often strings). */
function isoSec(secEpoch: unknown): string | null {
  const n = num(secEpoch)
  return n === null || n <= 0 ? null : new Date(n * 1000).toISOString()
}

function data(payload: unknown): unknown {
  return (payload as Dict)?.data
}

/**
 * lbank direction (CTP-style). VERIFIED 2026-07-03 against real closed-position
 * P&L (open vs close price sign): posiDirection 0 = LONG, 1 = SHORT
 * (`direction` is the inverse: 1 = LONG, 0 = SHORT). Not a guess — derived from
 * closeProfit math on production position_history. Fixes the null-side rows that
 * crashed positions_current (NOT NULL) and enriches history side.
 */
function lbankSide(item: Dict): string | null {
  const pd = item.posiDirection
  if (pd === '0' || pd === 0) return 'LONG'
  if (pd === '1' || pd === 1) return 'SHORT'
  const d = item.direction
  if (d === '1' || d === 1) return 'LONG'
  if (d === '0' || d === 0) return 'SHORT'
  return null
}

function pagedRecords(payload: unknown): { records: Dict[]; total: number | null } {
  const d = data(payload) as Dict | null
  const records = Array.isArray(d?.records) ? (d.records as Dict[]) : []
  return { records, total: int(d?.total) }
}

/** Avatar base verified from the rendered DOM (relative headPhoto paths). */
const AVATAR_BASE = 'https://www.lbank.com/static-old-backend'

function avatarUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0) return null
  if (v.startsWith('http')) return v
  if (v.startsWith('/')) return `${AVATAR_BASE}${v}`
  return null
}

export function parseLbankLeaderboardPage(raw: unknown, _ctx: ParseCtx): ParsedLeaderboardPage {
  const { records, total } = pagedRecords(raw)
  const rows: ParsedLeaderboardRow[] = []
  for (let i = 0; i < records.length; i++) {
    const item = records[i]
    if (!item.uuid) continue
    const headlineRoi = num(item.sprofitRate)
    const headlinePnl = num(item.sprofit)
    rows.push({
      exchangeTraderId: String(item.uuid),
      rank: i + 1, // positional; re-anchored across pages by the processor
      nickname: ((item.localNickname ?? item.nickname) as string) ?? null,
      avatarUrlOrigin: avatarUrl(item.headPhoto),
      walletAddress: null,
      traderKind: 'human', // no bot product on this board
      botStrategy: null,
      // s* fields = the window selected by the request's sortField prefix;
      // values are ALREADY percent.
      headlineRoi,
      headlinePnl,
      headlineMetricSources: {
        ...(headlineRoi === null ? {} : { roi: { fieldPath: 'data.records[].sprofitRate' } }),
        ...(headlinePnl === null ? {} : { pnl: { fieldPath: 'data.records[].sprofit' } }),
      },
      headlineWinRate: num(item.swinRate),
      // Board carries drawDown (already percent — "14.21" = 14.21%, per header) and
      // AUM (followerBalance, absolute). Extract them — were raw-only, capping
      // lbank's MDD/AUM at top-N-profile coverage.
      headlineMdd: num(item.drawDown),
      headlineAum: num(item.followerBalance),
      traderMeta: null,
      // sfollowerIncome, copier slots, medal badges, level,
      // 31-point sparkline... kept verbatim.
      raw: item,
    })
  }
  return { rows, reportedTotal: total }
}

interface ProfileBundle {
  headInfo?: unknown
  stat?: unknown
  profitRateChart?: unknown
  profitChart?: unknown
  volumeChart?: unknown
  tradePreference?: unknown
  timeframe?: number
}

/** [{dateTime ms, <valueKey>}] chart rows → series points. */
function chartPoints(
  payload: unknown,
  valueKey: string,
  decode: (v: unknown) => number | null
): Array<{ ts: string; value: number }> {
  const rows = data(payload)
  if (!Array.isArray(rows)) return []
  const points: Array<{ ts: string; value: number }> = []
  for (const row of rows as Dict[]) {
    const ts = isoMs(row.dateTime)
    const value = decode(row[valueKey])
    if (ts === null || value === null) continue
    points.push({ ts, value })
  }
  return points
}

/**
 * Profile bundle, one per TF (7/30). The Performance block (stat/v1/get) is
 * genuinely window-scoped via type=1w|1m.
 */
export function parseLbankProfile(raw: unknown, ctx: ParseCtx): ParsedProfile {
  const bundle = (raw ?? {}) as ProfileBundle
  const tf = (bundle.timeframe === 7 ? 7 : 30) as Timeframe
  const head = data(bundle.headInfo) as Dict | null
  const stat = data(bundle.stat) as Dict | null
  const prefs = data(bundle.tradePreference)

  const stats: ParsedStats[] = []
  if (stat) {
    const extras: Record<string, unknown> = {}
    if (head?.introduction) extras.introduction = head.introduction
    if (head?.traderLevel !== undefined) extras.trader_level = int(head.traderLevel)
    if (head?.maxFollowers !== undefined) extras.max_copier_slots = int(head.maxFollowers)
    if (head?.currentFollowers !== undefined) {
      extras.current_followers = int(head.currentFollowers)
    }
    if (stat.openPositions !== undefined) extras.open_positions = int(stat.openPositions)
    if (stat.countCloseOrders !== undefined) {
      extras.closed_positions = int(stat.countCloseOrders)
    }
    if (stat.followProfitNum !== undefined) {
      extras.profitable_copier_count = int(stat.followProfitNum)
    }
    // Lifetime trade count — headInfo exposes it; surfaces as the lifetime_trades
    // metric (Phase A: was raw-only).
    if (head?.totalTransactionNum !== undefined) {
      extras.lifetime_trades = int(head.totalTransactionNum)
    }
    // 累计跟单人数 + 带单天数 (逐图核对) — headInfo carries both, were unpromoted.
    if (head?.accumulatedFollowers !== undefined) {
      extras.copier_count_history = int(head.accumulatedFollowers)
    }
    if (head?.days !== undefined) extras.leading_days = int(head.days)

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: num(stat.profitRate), // already percent
      pnl: num(stat.profit),
      sharpe: null,
      mdd: num(stat.drawDown), // already percent
      winRate: num(stat.winRate), // already percent
      winPositions: null, // only order-level win counts exposed (raw)
      totalPositions: int(stat.tradeCount),
      copierPnl: num(stat.followerIncome),
      copierCount: int(stat.followerCount),
      aum: num(stat.followerBalance),
      volume: null, // daily volume bars in series instead
      profitShareRate: num(head?.profitShareRatio), // headInfo 分润比例 (percent)
      holdingDurationAvgHours: null, // holding-duration module not captured
      tradingPreferences: Array.isArray(prefs) ? { instruments: prefs } : null,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  // Copy Trading PnL chart: profitRateSum = cumulative PnL% (already %).
  const roiPoints = chartPoints(bundle.profitRateChart, 'profitRateSum', num)
  if (roiPoints.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPoints })
  const pnlPoints = chartPoints(bundle.profitChart, 'profit', num)
  if (pnlPoints.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPoints })
  const volPoints = chartPoints(bundle.volumeChart, 'volume', num)
  if (volPoints.length > 0) {
    series.push({ timeframe: tf, metric: 'volume_daily', points: volPoints })
  }

  return {
    stats,
    series,
    nickname: head ? (((head.localNickname ?? head.nickname) as string) ?? null) : null,
    avatarUrlOrigin: head ? avatarUrl(head.headImage) : null,
  }
}

/**
 * posiDirection "2" = one-way (net) position: the direction is carried by the
 * sign of `position` (RAW 2026-12-27/28, #1687: ETHUSDT position "-1" and
 * DOGE/XRP positive sizes in the same mode, with no `direction` field). A zero
 * or unreadable size has no direction and returns a null side, so the caller
 * fails the book closed. Size is reported unsigned, like the hedge-mode rows.
 */
function lbankNetPosition(item: Dict): { side: string | null; size: number | null } | null {
  if (item.posiDirection !== '2' && item.posiDirection !== 2) return null
  const qty = num(item.position)
  if (qty === null || qty === 0) return { side: null, size: null }
  return { side: qty > 0 ? 'LONG' : 'SHORT', size: Math.abs(qty) }
}

/** Bounded, log-safe rendering of an upstream enum value for diagnostics. */
function enumForLog(v: unknown): string {
  if (v === undefined) return 'missing'
  return JSON.stringify(v)?.slice(0, 24) ?? String(v)
}

/**
 * Current lead positions (GET trade/v1/positions/{openId}, plain array).
 * Side comes from posiDirection/direction (verified 0/1 mapping). A position
 * whose direction cannot be read fails the whole book closed with the actual
 * values named — never a guessed side, never a silently shortened book, and
 * never left for the positions_current NOT NULL constraint to reject (#1687).
 */
export function parseLbankPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  // Fail closed: Tier-D replaces the whole book. Success = code 200 (all
  // captured lbank fixtures); anything else, or non-array data, throws.
  const code = (raw as Dict | null)?.code
  if (code !== 200 && code !== '200') {
    throw new Error(`[lbank] positions returned a non-success API envelope (code=${String(code)})`)
  }
  const list = data(raw)
  if (!Array.isArray(list)) {
    throw new Error('[lbank] positions returned a malformed envelope (data is not an array)')
  }
  const out: ParsedPosition[] = []
  for (const item of list as Dict[]) {
    if (!item.instrumentID) continue
    const net = lbankNetPosition(item)
    const side = net ? net.side : lbankSide(item) // posiDirection 0=LONG/1=SHORT (verified via P&L math)
    if (side === null) {
      throw new Error(
        `[lbank] position ${String(item.instrumentID).slice(0, 32)} has an unrecognised direction ` +
          `(posiDirection=${enumForLog(item.posiDirection)}, direction=${enumForLog(item.direction)})`
      )
    }
    out.push({
      symbol: String(item.instrumentID),
      side,
      leverage: num(item.leverage),
      size: net ? net.size : num(item.position),
      entryPrice: num(item.costPrice) ?? num(item.openPrice),
      markPrice: null,
      unrealizedPnl: null, // not exposed on this endpoint
      raw: item,
    })
  }
  return out
}

/** Deterministic natural-key hash for idempotent history upserts. */
export function dedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

/**
 * Order History tab (GET stat/v1/position/history): closed positions,
 * newest first; positionID is the natural key. SECONDS epochs.
 */
export function parseLbankPositionHistory(raw: unknown, _ctx: ParseCtx): ParsedHistoryRow[] {
  const { records } = pagedRecords(raw)
  const out: ParsedHistoryRow[] = []
  for (const item of records) {
    if (!item.instrumentID) continue
    out.push({
      kind: 'position_history',
      openedAt: isoSec(item.insertTime),
      closedAt: isoSec(item.closeTime),
      symbol: String(item.instrumentID),
      side: lbankSide(item), // posiDirection 0=LONG/1=SHORT (verified via P&L math)
      leverage: num(item.leverage),
      size: num(item.volume),
      entryPrice: num(item.positionOpenPrice) ?? num(item.openPrice),
      exitPrice: num(item.closePrice),
      realizedPnl: num(item.closeProfit),
      dedupeHash: item.positionID
        ? dedupeHash('lbank_ph', item.positionID)
        : dedupeHash('lbank_ph', item.instrumentID, item.insertTime, item.closeTime),
      raw: item,
    })
  }
  return out
}

export function parseLbankHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  switch (kind) {
    case 'position_history':
      return parseLbankPositionHistory(raw, ctx)
    case 'copiers':
      return parseLbankCopiersV1(raw, ctx)
    default:
      // order-level fills and transfers are not exposed publicly.
      throw new Error(`[lbank] history surface ${kind} not supported`)
  }
}
