/**
 * Blofin pure parsers (spec §11.14) — work on stored RAW payloads only
 * (re-parse guarantee, spec §5.5).
 *
 * One adapter serves blofin_futures + blofin_spot via src.meta.boardKey. The
 * "All Traders" board is a POST endpoint that returns FULL per-TF stats per
 * trader plus a cumulative-ROI chart, so the leaderboard crawl alone covers
 * the per-TF profile-stats requirement (the dedicated profile page is a
 * click-guarded SPA route with no reachable per-uid JSON endpoint):
 *   futures: POST /uapi/v1/copy/v2/trader/list
 *   spot:    POST /sapi/v1/spot_copy/trader/list
 *   body: {sort_field:"roi", range_time:"1"|"2"|"3" (=7|30|90d), page_num,
 *          page_size, trading_bots_type:[], tag_list:[], ...}
 *   data: {trader_info[], page_total, pages, page_num, page_size, range_time}
 *
 * Row (decimals): roi, mdd; plus pnl, aum, sharpe_ratio, followers,
 * followers_max, verified, and chart_data.roi[{time(ms), data}] (per-TF
 * cumulative ROI series, kept verbatim in raw). The board exposes no
 * per-row bot flag — trader_kind defaults to human; the Trading Bots
 * dropdown (trading_bots_type filter) would need a separate tagging pass
 * (documented gap).
 *
 * Verified by live capture 2026-06-11 (blofin-*-debug scripts, deleted).
 */

import { createHash } from 'crypto'
import type {
  BoardSeriesBlock,
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedPosition,
  ParsedProfile,
  ParsedStats,
  RankingTimeframe,
} from '../../core/types'
import { positionEnvelopeRows } from '../../core/position-snapshot'
import { parseBlofinCopiersV1 } from './copier-parser-v1'

type Dict = Record<string, unknown>

/** Stable natural identity for idempotent record upserts (spec §2.3). */
function blofinDedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

/** ms epoch → ISO, or null. */
function isoMs(v: unknown): string | null {
  const n = num(v)
  if (n === null || n <= 0) return null
  return new Date(n).toISOString()
}

/** data[] of a {code,data} record envelope. */
function dataRows(raw: unknown): Dict[] {
  const d = (raw as Dict)?.data
  return Array.isArray(d) ? (d as Dict[]) : []
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function int(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n)
}

/** Blofin roi/mdd are decimal fractions (4.5583 = 455.83%). */
function pct(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : n * 100
}

/** Largest percentage strictly below 100 at the two decimals we publish. */
const MDD_BELOW_FULL_MAX = 99.99

/**
 * Drawdown as a percentage. Blofin sends it as a decimal string; one strictly
 * below 1 can still parse to exactly 1.0 ("0.999999999999999994", #1690), and
 * one like "0.99995" rounds to 100.00 at two decimals. Either would publish as
 * a 100% (out-of-range, emptied) drawdown, while Blofin itself shows 99.99%.
 * A decimal text below 1 therefore never exceeds 99.99. "1" and above are
 * unchanged.
 */
function mddPct(v: unknown): number | null {
  const p = pct(v)
  if (p === null || p <= MDD_BELOW_FULL_MAX) return p
  const belowOne = typeof v === 'string' && /^\s*\+?0?\.\d+\s*$/.test(v)
  return belowOne ? MDD_BELOW_FULL_MAX : p
}

/**
 * A window in which nothing moved: zero ROI, zero PnL and a cumulative-ROI
 * chart whose every point is zero. Blofin still returns a non-zero `mdd` for
 * such rows — the last active window's value, carried over (full sweep
 * 2026-11-22, 576 futures traders: 255/482 flat 7D rows, 215/422 30D, 189/347
 * 90D, e.g. a 147.9% drawdown on an account with no trade in any period). A
 * window with no movement has no drawdown of its own, so that value is not a
 * period metric. The sweep found no flat row with a trade in the period.
 */
function isFlatWindow(item: Dict): boolean {
  if (num(item.roi) !== 0 || num(item.pnl) !== 0) return false
  const points = (item.chart_data as Dict | undefined)?.roi
  if (!Array.isArray(points) || points.length === 0) return false
  return (points as Dict[]).every((point) => num(point?.data) === 0)
}

function traderInfo(payload: unknown): Dict[] {
  const data = (payload as Dict)?.data as Dict | undefined
  const list = data?.trader_info
  return Array.isArray(list) ? (list as Dict[]) : []
}

/**
 * trader/list page → per-TF rows. The full row (mdd, sharpe_ratio, aum,
 * followers, verified, chart_data) is preserved in raw (spec §3) — it is the
 * per-TF profile-stats substrate since no per-uid profile endpoint exists.
 */
export function parseBlofinLeaderboardPage(payload: unknown, ctx: ParseCtx): ParsedLeaderboardPage {
  const rows: ParsedLeaderboardRow[] = []
  const list = traderInfo(payload)
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const id = item.uid
    if (id === null || id === undefined) continue
    const headlineRoi = pct(item.roi)
    const headlinePnl = num(item.pnl)
    // The row's win_rate is the period's winning_trades / trades (sweep
    // 2026-11-22, 576 futures traders x 3 periods: equal to the profile's
    // period win_ratio_all on 574/576 rows per period, and to wins/trades on
    // 59/61, 133/134, 213/214 traded rows; truncated to 4 decimals, e.g.
    // 28/60 = 0.4666). With zero trades the source
    // reports 0 (1,319 of 1,319 zero-trade rows), which is no win rate at
    // all; the row has no trade count to tell that from a real 0%, so a zero
    // stays NULL and the profile crawl supplies it.
    const boardWinRate = pct(item.win_rate)
    // Verified on the futures board only; the spot row is left unread.
    const headlineWinRate =
      ctx.sourceSlug !== 'blofin_futures' || boardWinRate === null || boardWinRate === 0
        ? null
        : boardWinRate
    const boardMdd = mddPct(item.mdd)
    // A flat window's mdd is carried over, not this period's (isFlatWindow):
    // keep it out of the metric and on record under extras.
    const carriedMdd = boardMdd !== null && boardMdd !== 0 && isFlatWindow(item)
    rows.push({
      exchangeTraderId: String(id),
      rank: i + 1, // sorted list; re-anchored across pages by the caller
      nickname: typeof item.nick_name === 'string' ? item.nick_name : null,
      avatarUrlOrigin: typeof item.profile === 'string' ? item.profile : null,
      walletAddress: null,
      // No per-row bot flag (only the trading_bots_type FILTER distinguishes
      // them) — default human; bot tagging is a documented gap.
      traderKind: 'human',
      botStrategy: null,
      headlineRoi,
      headlinePnl,
      headlineWinRate,
      headlineMetricSources: {
        ...(headlineRoi === null ? {} : { roi: { fieldPath: 'data.trader_info[].roi' } }),
        ...(headlinePnl === null ? {} : { pnl: { fieldPath: 'data.trader_info[].pnl' } }),
      },
      // Blofin has NO per-uid profile endpoint, so the board IS the stats
      // substrate (spec §0): carry mdd/sharpe/aum/copier_count straight into
      // trader_stats via the publish headline upsert. mdd is a decimal
      // fraction (×100); followers = current copier count.
      headlineMdd: carriedMdd ? null : boardMdd,
      ...(carriedMdd ? { headlineExtras: { carried_mdd: boardMdd } } : {}),
      headlineSharpe: num(item.sharpe_ratio),
      headlineAum: num(item.aum),
      headlineCopierCount: int(item.followers),
      raw: item,
    })
  }
  const total = int(((payload as Dict)?.data as Dict | undefined)?.page_total)
  return { rows, reportedTotal: total }
}

/**
 * Board-level free series (spec §13.1): each board row embeds
 * `chart_data.roi` = {time(ms), data} — a per-TF cumulative ROI series
 * (decimal fraction, ×100), so EVERY ranked trader gets a chart with no
 * extra fetch. Blofin has NO per-uid profile endpoint (parseProfile is a
 * no-op), so the board is the ONLY series source. The board is per-TF
 * (range_time), so points belong to `timeframe`.
 */
/**
 * Per-trader profile (headful-discovered endpoints, 2026-07-02). Adds the
 * risk metrics the board omits — sharpe/sortino/calmar/volatility/annualized_roi
 * — plus per-symbol trading preferences + the roi/pnl chart. Scales match the
 * board (roi/mdd/win_ratio are decimal fractions → pct()×100); sharpe/sortino/
 * calmar are raw ratios blofin computes itself. Every field NULL-collapses.
 *
 * blofin_spot (public probe 2026-11-20, /sapi/v1/spot_copy/trader/*): the
 * indicators response has the same fields minus the volume ones. Its
 * stat/performance response is an object, not an array:
 *   data: {performance:{roi,pnl,max_drawdown,win_rate}, roi:[{time,value}],
 *          pnl:[{time,value}], symbols:[{symbol,trades,ratio,win_ratio}]}
 * `roi` is the cumulative series of the board chart; `pnl` is one bar per day
 * (not cumulative), so it is not written as the cumulative pnl series.
 * `symbols` is the per-symbol table futures serves from symbol_performance.
 */
export function parseBlofinProfile(rawPayload: unknown, ctx: ParseCtx): ParsedProfile {
  const p = (rawPayload ?? {}) as Dict
  const tf = (num(p.timeframe) ?? 90) as RankingTimeframe
  const ind = ((p.indicators as Dict)?.data ?? null) as Dict | null
  const info = ((p.info as Dict)?.data ?? null) as Dict | null
  const perf = (p.performance as Dict)?.data
  const spotPerf = perf !== null && typeof perf === 'object' && !Array.isArray(perf)
  const symbolPerf = spotPerf
    ? (perf as Dict).symbols
    : ((p.symbolPerf as Dict)?.data as Dict | null)?.symbols

  const stats: ParsedStats[] = []
  if (ind) {
    const extras: Record<string, unknown> = {}
    const put = (k: string, v: number | null) => {
      if (v !== null) extras[k] = v
    }
    put('sortino', num(ind.sortino_ratio))
    put('calmar', num(ind.calmar_ratio))
    put('volatility', num(ind.volatility))
    put('down_risk', num(ind.down_risk))
    put('annualized_roi', pct(ind.annualized_roi))
    put('copier_pnl', num(ind.copier_volume))
    // With zero trades in the period the reported max_drawdown is the last
    // active window's value carried over (same sweep as isFlatWindow: 287/515
    // zero-trade 7D rows carry a non-zero one). Not a period metric.
    const periodMdd = mddPct(ind.max_drawdown)
    const mddIsCarried = int(ind.trades) === 0 && periodMdd !== null && periodMdd !== 0
    if (mddIsCarried) put('carried_mdd', periodMdd)

    // Per-symbol trading preferences (AssetPreference reads .assets[{asset,volume}]).
    let tradingPreferences: Record<string, unknown> | null = null
    if (Array.isArray(symbolPerf) && symbolPerf.length > 0) {
      const assets = (symbolPerf as Dict[])
        .map((s) => ({
          asset: typeof s.symbol === 'string' ? s.symbol : null,
          volume: num(s.ratio),
          win_rate: pct(s.win_ratio),
          trades: int(s.trades),
        }))
        .filter((a) => a.asset !== null)
      if (assets.length > 0) tradingPreferences = { assets }
    }

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: pct(ind.roi),
      pnl: num(ind.real_pnl ?? ind.pnl_all),
      sharpe: num(ind.sharpe_ratio),
      mdd: mddIsCarried ? null : periodMdd,
      // win_ratio_all is the period's winning_trades / trades. With zero
      // trades the source reports "0", which is no win rate at all.
      winRate: int(ind.trades) === 0 ? null : pct(ind.win_ratio_all),
      winPositions: int(ind.winning_trades),
      totalPositions: int(ind.trades),
      copierPnl: null,
      copierCount: null,
      aum: null,
      volume: num(ind.trade_volume),
      profitShareRate: null,
      holdingDurationAvgHours: null,
      tradingPreferences,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  if (Array.isArray(perf)) {
    const roiPts: Array<{ ts: string; value: number }> = []
    const pnlPts: Array<{ ts: string; value: number }> = []
    for (const row of perf as Dict[]) {
      const t = num(row.time)
      if (t === null || t <= 0) continue
      const ts = new Date(t).toISOString()
      const r = pct(row.roi)
      const pnl = num(row.total_pnl)
      if (r !== null) roiPts.push({ ts, value: r })
      if (pnl !== null) pnlPts.push({ ts, value: pnl })
    }
    roiPts.sort((a, b) => (a.ts < b.ts ? -1 : 1))
    pnlPts.sort((a, b) => (a.ts < b.ts ? -1 : 1))
    if (roiPts.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPts })
    if (pnlPts.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPts })
  } else if (spotPerf && Array.isArray((perf as Dict).roi)) {
    const roiPts: Array<{ ts: string; value: number }> = []
    for (const row of (perf as Dict).roi as Dict[]) {
      const t = num(row.time)
      const r = pct(row.value)
      if (t === null || t <= 0 || r === null) continue
      roiPts.push({ ts: new Date(t).toISOString(), value: r })
    }
    roiPts.sort((a, b) => (a.ts < b.ts ? -1 : 1))
    if (roiPts.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPts })
  }

  return {
    stats,
    series,
    nickname: info && typeof info.nick_name === 'string' ? info.nick_name : null,
    avatarUrlOrigin: info && typeof info.profile === 'string' ? info.profile : null,
  }
}

export function parseBlofinLeaderboardSeries(
  payload: unknown,
  _ctx: ParseCtx,
  timeframe: RankingTimeframe
): Map<string, BoardSeriesBlock[]> {
  const out = new Map<string, BoardSeriesBlock[]>()
  for (const item of traderInfo(payload)) {
    const id = item.uid
    if (id === null || id === undefined) continue
    const chartData = (item.chart_data ?? null) as Dict | null
    const roi = Array.isArray(chartData?.roi) ? (chartData!.roi as Dict[]) : []
    const points = roi
      .map((p) => ({ t: num(p.time), value: pct(p.data) }))
      .filter((p): p is { t: number; value: number } => p.t !== null && p.t > 0 && p.value !== null)
      .sort((a, b) => a.t - b.t)
      .map((p) => ({ ts: new Date(p.t).toISOString(), value: p.value }))
    if (points.length > 0) out.set(String(id), [{ timeframe, metric: 'roi', points }])
  }
  return out
}

// ── Record surfaces (public unsigned uapi, discovered 2026-07-02) ────────────
// The detail-page UI tabs are login-gated, but the underlying uapi endpoints
// are PUBLIC + unsigned (same as the profile stat endpoints):
//   POST /uapi/v1/copy/trader/order/list    {uid} → current OPEN positions
//        (close_time=null; mark_price/unrealized_pnl)
//   POST /uapi/v1/copy/trader/order/history {uid} → CLOSED positions
//        (open/close time+price, order_side, leverage, roe)
//   POST /uapi/v1/copy/trader/copiers       {uid} → copiers (nick_name masked)
// Blofin order rows carry position_side=NET, so direction = order_side
// (BUY=long, SELL=short). History rows expose roe (return ratio) but not a
// per-position realized-PnL amount → realizedPnl left honest-null, roe in raw.

/** Current open positions (order/list, close_time==null) → ParsedPosition[].
 *  Blofin is NET mode and order/list returns per-ORDER rows, so multiple
 *  sub-orders share one (symbol, side) net position — they MUST be aggregated
 *  (size summed, entry size-weighted) or the (trader,symbol,side) upsert key
 *  collides ("ON CONFLICT cannot affect row a second time"). */
export function parseBlofinPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  const byKey = new Map<
    string,
    {
      symbol: string
      side: string | null
      leverage: number | null
      size: number
      notional: number
      upnl: number | null
      mark: number | null
      rows: Dict[]
    }
  >()
  const rows = positionEnvelopeRows(
    'blofin',
    raw,
    (e) => e.code === 200,
    (e) => e.data
  )
  for (const r of rows) {
    if (r.close_time !== null && r.close_time !== undefined) continue // closed → history surface
    const symbol = typeof r.symbol === 'string' ? r.symbol : null
    if (!symbol) continue
    const side = typeof r.order_side === 'string' ? r.order_side : null
    const key = `${symbol}|${side}`
    const size = num(r.quantity) ?? 0
    const entry = num(r.avg_open_price)
    const upnl = num(r.unrealized_pnl)
    const agg = byKey.get(key) ?? {
      symbol,
      side,
      leverage: num(r.leverage),
      size: 0,
      notional: 0,
      upnl: null,
      mark: num(r.mark_price),
      rows: [],
    }
    agg.size += size
    if (entry !== null) agg.notional += size * entry
    if (upnl !== null) agg.upnl = (agg.upnl ?? 0) + upnl
    if (agg.mark === null) agg.mark = num(r.mark_price)
    agg.rows.push(r)
    byKey.set(key, agg)
  }
  return [...byKey.values()].map((a) => ({
    symbol: a.symbol,
    side: a.side,
    leverage: a.leverage,
    size: a.size > 0 ? a.size : null,
    entryPrice: a.size > 0 && a.notional > 0 ? a.notional / a.size : null, // size-weighted avg
    markPrice: a.mark,
    unrealizedPnl: a.upnl,
    raw: a.rows.length === 1 ? a.rows[0] : { aggregated_orders: a.rows },
  }))
}

/** Closed-position history (order/history) + copiers (trader/copiers). */
export function parseBlofinHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  if (kind === 'position_history') {
    const out: ParsedHistoryRow[] = []
    for (const r of dataRows(raw)) {
      const symbol = typeof r.symbol === 'string' ? r.symbol : null
      if (!symbol) continue
      out.push({
        kind: 'position_history',
        openedAt: isoMs(r.open_time),
        closedAt: isoMs(r.close_time) ?? ctx.scrapedAt,
        symbol,
        side: typeof r.order_side === 'string' ? r.order_side : null,
        leverage: num(r.leverage),
        size: num(r.quantity),
        entryPrice: num(r.avg_open_price),
        exitPrice: num(r.avg_close_price),
        realizedPnl: num(r.real_pnl), // often null; roe rides in raw
        dedupeHash: blofinDedupeHash('blofin_ph', r.id_md5 ?? r.id, r.close_time),
        raw: r,
      })
    }
    return out
  }

  if (kind === 'copiers') {
    return parseBlofinCopiersV1(raw, ctx)
  }

  return [] // orders / transfers not exposed by blofin
}
