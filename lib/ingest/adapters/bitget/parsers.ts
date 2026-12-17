/**
 * Bitget pure parsers (spec §11.4) — work on stored RAW payloads only.
 *
 * The public copy-trading API has two response shapes in the wild:
 *   currentTrader/list (GET): roi/winRate/drawDown already in PERCENT,
 *     ids in traderId, names in traderName, avatar in headUrl
 *   traderList (POST, legacy VPS path): ratios as DECIMALS (0.155=15.5%),
 *     ids in traderUid, names in traderNickName, avatar in headPic
 * Both are handled; raw items are kept verbatim per spec §3.
 */

import { createHash } from 'crypto'
import type {
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedPosition,
  ParsedPositionHistoryFieldSources,
  ParsedPositionHistoryLimitation,
  ParsedProfile,
  ParsedStats,
  Timeframe,
} from '../../core/types'
import { parseBitgetCopiersV1 } from './copier-parser-v1'
import { LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT } from '../../acquisition-manifest'
import { BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT } from './history-terminal'

type Dict = Record<string, unknown>

function unwrapHistoryPage(raw: unknown): unknown {
  return (raw as Dict)?.contract === BITGET_HISTORY_PAGE_ENVELOPE_CONTRACT
    ? (raw as Dict).response
    : raw
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v !== 'number' && typeof v !== 'string') return null
  if (typeof v === 'string' && v.trim().length === 0) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function int(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n)
}

function iso(v: unknown): string | null {
  const ms = num(v)
  if (ms === null || ms <= 0) return null
  const parsed = new Date(ms)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function sourceIdentity(v: unknown): string | null {
  if (typeof v === 'string') {
    return v.length > 0 && v === v.trim() ? v : null
  }
  return typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : null
}

function sourceMarker(v: unknown): string | null {
  if (typeof v === 'string') {
    const normalized = v.trim()
    return normalized.length > 0 ? normalized : null
  }
  return typeof v === 'number' && Number.isFinite(v) ? String(v) : null
}

function claimPositionField(
  sources: ParsedPositionHistoryFieldSources,
  field: keyof ParsedPositionHistoryFieldSources,
  value: unknown,
  ...fieldPaths: [string, ...string[]]
): void {
  if (value !== null && value !== undefined) sources[field] = { fieldPaths }
}

/** Percent-or-decimal disambiguation: decimal shape uses different keys. */
function pct(item: Dict, pctKey: string, decimalKeys: string[]): number | null {
  const direct = num(item[pctKey])
  if (direct !== null) return direct
  for (const key of decimalKeys) {
    const dec = num(item[key])
    if (dec !== null) return dec * 100
  }
  return null
}

function withoutKlineProfit(item: Dict): Dict {
  const { klineProfit: _klineProfit, ...rest } = item
  return rest
}

function listOf(payload: unknown): Dict[] {
  const data = ((payload as Dict)?.data ?? {}) as Dict
  // UTA traderView puts the board in data.rows; legacy shapes use list/traderList.
  const list = data.rows ?? data.list ?? data.traderList ?? []
  return Array.isArray(list) ? (list as Dict[]) : []
}

/** UTA itemVoList → metric map: [{showColumnCode, comparedValue}, ...]. */
function utaColumns(item: Dict): Record<string, number | null> {
  const out: Record<string, number | null> = {}
  const cols = item.itemVoList
  if (Array.isArray(cols)) {
    for (const col of cols as Dict[]) {
      const code = col.showColumnCode
      if (typeof code === 'string') out[code] = num(col.comparedValue)
    }
  }
  return out
}

/**
 * bitget_futures segments (#715): the board is read ROI descending (segment 1)
 * and ROI ascending (segment 2), each a partition of the V4 capture. Only the
 * rows with a non-zero ROI are published (owner decision 2026-11-30): a
 * segment keeps the rows of its own sign, and the rows past its boundary
 * (ROI 0, or the other sign) are dropped here; the manifest counts them as
 * deduplicated, never rejected.
 */
export const BITGET_FUTURES_SEGMENT_PARTITIONS = Object.freeze({
  roi_desc: { segment: 1 as const, sortFlag: 0 },
  roi_asc: { segment: 2 as const, sortFlag: 1 },
})

type BitgetFuturesPartitionId = keyof typeof BITGET_FUTURES_SEGMENT_PARTITIONS

/** A V4 parser page: the exact upstream payload in its partition envelope. */
function bitgetSegmentEnvelope(payload: unknown): { payload: unknown; segment: 1 | 2 } | null {
  const wrapper = payload as Dict
  if (wrapper?.data_contract !== LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT) return null
  const partition = wrapper.partition_id
  if (
    typeof partition !== 'string' ||
    !Object.prototype.hasOwnProperty.call(BITGET_FUTURES_SEGMENT_PARTITIONS, partition)
  ) {
    throw new TypeError(`[bitget] unknown board partition ${String(partition)}`)
  }
  return {
    payload: wrapper.payload,
    segment: BITGET_FUTURES_SEGMENT_PARTITIONS[partition as BitgetFuturesPartitionId].segment,
  }
}

export function parseBitgetLeaderboardPage(
  envelopeOrPayload: unknown,
  _ctx: ParseCtx
): ParsedLeaderboardPage {
  const envelope = bitgetSegmentEnvelope(envelopeOrPayload)
  const payload = envelope === null ? envelopeOrPayload : envelope.payload
  const data = ((payload as Dict)?.data ?? {}) as Dict
  // UTA: data.totals is the PAGE row count and nextFlag drives pagination —
  // there is no global total, so reportedTotal stays null for that shape.
  const reportedTotal = data.nextFlag === undefined ? int(data.total) : null
  const items = listOf(payload)
  // Only UTA itemVoList columns (data.rows) match the registered field paths;
  // legacy list shapes and their fallback keys claim no lineage.
  const uta = Array.isArray(data.rows)

  const rows: ParsedLeaderboardRow[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    // traderUid = the trader identity (UTA); portfolioId stays in raw.
    const id = item.traderUid ?? item.traderId
    if (!id) continue
    const cols = utaColumns(item)
    // A segment keeps only the rows of its own sign; they rank in board order
    // from 1 (the processor anchors segment 2 in reverse after segment 1).
    if (envelope !== null) {
      const roi = cols.profit_rate
      if (roi === null || roi === undefined || !(envelope.segment === 1 ? roi > 0 : roi < 0)) {
        continue
      }
    }
    // type 1 = classic copy-trading expert (trigger/trace profile family);
    // type 2 = UTA portfolio trader — profile endpoints are keyed by
    // portfolioId, so persist it as a routing fact on the trader row.
    const traderType = num(item.type)
    const traderMeta: Record<string, unknown> = {}
    if (traderType !== null) traderMeta.bitget_trader_type = traderType
    if (item.portfolioId) traderMeta.portfolio_id = String(item.portfolioId)
    rows.push({
      traderMeta: Object.keys(traderMeta).length > 0 ? traderMeta : null,
      exchangeTraderId: String(id),
      // Sort order is the rank; re-anchored across pages by the caller.
      rank: envelope !== null ? rows.length + 1 : (int(item.rank) ?? i + 1),
      nickname:
        (item.displayName as string) ??
        (item.traderName as string) ??
        (item.traderNickName as string) ??
        null,
      avatarUrlOrigin: (item.headPic as string) ?? (item.headUrl as string) ?? null,
      walletAddress: null,
      traderKind: 'human',
      botStrategy: null,
      headlineRoi: cols.profit_rate ?? pct(item, 'roi', ['profitRate', 'returnRate']),
      // The futures board names the leader's PnL column total_income; the spot
      // and cfd boards name the same column total_profit (probed 2026-11-21:
      // their five columns are profit_rate, total_profit, total_follow_profit,
      // aum, winning_rate under every sortRule). total_follow_profit is the
      // copiers' profit.
      headlinePnl: cols.total_income ?? cols.total_profit ?? num(item.profit ?? item.totalProfit),
      headlineMetricSources: {
        ...(uta && cols.profit_rate != null
          ? { roi: { fieldPath: 'data.rows[].itemVoList[profit_rate].comparedValue' } }
          : {}),
        ...(uta && cols.total_income != null
          ? { pnl: { fieldPath: 'data.rows[].itemVoList[total_income].comparedValue' } }
          : {}),
      },
      headlineWinRate: cols.winning_rate ?? pct(item, 'winRate', ['winningRate']),
      // Only the futures board has a max-drawdown column (already a percent);
      // spot and cfd never return one, whatever the sort.
      headlineMdd: cols.max_retracement ?? null,
      // A UTA board row carries followCount, the portfolio's copiers right
      // now (next to maxFollowCount, the cap), on the futures, cfd and spot
      // boards. It is the profile's curFollowCount of the same portfolio
      // (portfolio 1446487090121363456: 72 on a board row, 70 in the
      // uta-details fixture read at another time), and the trader page
      // already shows it as the copier count (lib/data/serving/board-extras.ts).
      // It was kept only in raw, and publication reads a copier count only
      // with evidence, so the public copiers column was empty for every
      // bitget_futures and bitget_cfd trader (#953). The count is the ranked
      // portfolio's, like the row's ROI and PnL. Legacy list shapes claim
      // nothing.
      ...(uta ? { headlineCopierCount: int(item.followCount) } : {}),
      // Without klineProfit: that daily PnL series ({ rows: [{ amount,
      // dataTime }] }) grows with the window (0.4 KB on a 7D row, 4.3 KB of
      // 5.5 KB on a 90D row; 31 MB for one bitget_spot 90D board) and inflates
      // the entries insert that must fit the 120 s fenced write budget.
      // Nothing reads it from the entry (the first-screen projection expected
      // an array and got null for this object), and the stored RAW page keeps
      // it.
      raw: withoutKlineProfit(item),
    })
  }
  return { rows, reportedTotal }
}

/** Kline rows shared by roiRows/pnlRows/netProfitKlineDTO: {amount, dataTime ms}. */
function klinePoints(node: unknown): Array<{ ts: string; value: number }> {
  const rows = (node as Dict)?.rows
  if (!Array.isArray(rows)) return []
  const points: Array<{ ts: string; value: number }> = []
  for (const row of rows as Dict[]) {
    const ts = num(row.dataTime)
    const value = num(row.amount)
    if (ts === null || value === null) continue
    points.push({ ts: new Date(ts).toISOString(), value })
  }
  return points
}

/**
 * Real profile bundle (verified by live capture 2026-06-11):
 *   detailV2:  POST /v1/trigger/trace/public/traderDetailPageV2 {traderUid}
 *              → identity, AUM, 分润比例, copier block, labels
 *   cycleData: POST /v1/trigger/trace/public/cycleData {triggerUserId, cycleTime}
 *              → statisticsDTO (per-TF 表现 block) + roiRows/pnlRows
 *                (cumulative 收益率 / 盈亏 chart series, §11.4)
 * Verified invariants: pnlRows last point == statisticsDTO.profit and
 * roiRows last point == statisticsDTO.profitRate (both already percent/quote).
 */
export function parseBitgetProfile(raw: unknown, ctx: ParseCtx): ParsedProfile {
  const bundle = (raw ?? {}) as {
    detailV2?: Dict
    cycleData?: Dict
    utaDetails?: Dict
    utaPerformance?: Dict
    utaChart?: Dict
    cfdDetails?: Dict
    cfdPerformance?: Dict
    timeframe?: number
  }
  if (bundle.cfdPerformance || bundle.cfdDetails) return parseBitgetCfdProfile(bundle, ctx)
  if (bundle.utaPerformance || bundle.utaDetails) return parseBitgetUtaProfile(bundle, ctx)
  const tf = (bundle.timeframe ?? 90) as Timeframe
  const info = ((bundle.detailV2 as Dict)?.data ?? null) as Dict | null
  const cycle = ((bundle.cycleData as Dict)?.data ?? null) as Dict | null
  const st = (cycle?.statisticsDTO ?? null) as Dict | null
  const positionTime = (cycle?.positionTimeDTO ?? null) as Dict | null
  // averageHoldingTime unit is seconds (bucket boundaries / longestHoldingTime
  // only make sense as seconds for multi-day swing positions).
  const avgHoldingSecs = num(positionTime?.averageHoldingTime)

  const stats: ParsedStats[] = []
  if (st) {
    const extras: Record<string, unknown> = {}
    if (st.tradeFrequency !== undefined) extras.trade_frequency = num(st.tradeFrequency)
    if (st.largestProfit !== undefined) extras.largest_profit = num(st.largestProfit)
    if (st.largestLoss !== undefined) extras.largest_loss = num(st.largestLoss)
    // 多空比 — raw is an object {longOrder, shortOrder}; the registry metric
    // wants a finite ratio (long÷short), so promoteExtrasMetrics never surfaced
    // the object. Write the numeric ratio; keep the order breakdown separately.
    if (st.longShortRatio && typeof st.longShortRatio === 'object') {
      const lsr = st.longShortRatio as Record<string, unknown>
      const lo = num(lsr.longOrder)
      const so = num(lsr.shortOrder)
      if (lo !== null && so !== null && so > 0) {
        extras.long_short_ratio = Math.round((lo / so) * 100) / 100
      }
      if (lo !== null && so !== null) extras.long_short_orders = { long: lo, short: so }
    }
    if (st.lossTrades !== undefined) extras.loss_trades = int(st.lossTrades)
    if (positionTime) {
      // 平均/最长持仓时长 + 按时长桶的盈亏分布(positionTimeDTO.rows),供前端
      // 持仓时长分布模块(spec §2.5c)。longestHoldingTime 同 averageHoldingTime 为秒。
      const longest = num(positionTime.longestHoldingTime)
      if (longest !== null) extras.longest_holding_time_secs = longest
      if (Array.isArray(positionTime.rows)) extras.holding_distribution = positionTime.rows
    }
    if (info) {
      if (info.settledInDays !== undefined) extras.settled_in_days = int(info.settledInDays)
      // 总资产 (逐图核对 image22) — trace-path detailV2 carries totalEquity too
      // (masked in some fixtures, real in prod). Was only captured on UTA path.
      if (info.totalEquity !== undefined) {
        const eq = num(info.totalEquity)
        if (eq !== null) extras.total_equity = eq
      }
      if (info.followerCount !== undefined) extras.copier_count_current = int(info.followerCount)
      if (info.maxFollowCount !== undefined) extras.copier_count_max = int(info.maxFollowCount)
      if (Array.isArray(info.labelVos)) {
        extras.style_labels = (info.labelVos as Dict[])
          .map((l) => l.name)
          .filter((n): n is string => typeof n === 'string')
      }
    }

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: num(st.profitRate), // already percent
      pnl: num(st.profit),
      sharpe: null, // Bitget does not expose Sharpe — NULL means "not exposed"
      mdd: num(st.maxRetracement), // already percent
      winRate: num(st.winningRate), // already percent
      winPositions: int(st.profitTrades),
      totalPositions: int(st.totalTrades),
      copierPnl: num(st.totalFollowProfit),
      copierCount: int(st.totalFollowers),
      aum: num(st.aum),
      volume: null,
      profitShareRate: num(st.distributeRatio), // percent (e.g. "10")
      holdingDurationAvgHours: avgHoldingSecs === null ? null : avgHoldingSecs / 3600,
      tradingPreferences: (cycle?.symbolDistributeDetail ?? null) as Dict | null,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  const roiPoints = klinePoints(cycle?.roiRows) // 收益率 curve (cumulative %)
  if (roiPoints.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPoints })
  const pnlPoints = klinePoints(cycle?.pnlRows) // 盈亏 toggle (cumulative quote)
  if (pnlPoints.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPoints })

  return {
    stats,
    series,
    nickname: info
      ? ((info.displayName as string) ?? (info.traderNickName as string) ?? null)
      : null,
    avatarUrlOrigin: info ? ((info.headPic as string) ?? null) : null,
  }
}

/** Open positions (traderPosition) `holdSide`: 1 = long, 2 = short. */
function bitgetSide(v: unknown): 'long' | 'short' | null {
  const n = num(v)
  if (n === 1) return 'long'
  if (n === 2) return 'short'
  return null
}

const BITGET_HISTORY_SIDE_DESC: Readonly<Record<string, 'long' | 'short'>> = Object.freeze({
  多仓: 'long',
  空仓: 'short',
})

/**
 * 历史带单 (historyList) rows use a different encoding from open positions:
 * `position` 0 = 空仓 (short), 1 = 多仓 (long) — the live capture
 * position-history-p1.json has 13 rows `0/空仓` and 7 rows `1/多仓` (#1557).
 * Reading it with the holdSide 1/2 code made every short null. When
 * `positionDesc` is present it must agree, else the side is unknown.
 * Rows without `position` keep the older holdSide 1/2 reading.
 */
export function bitgetHistorySide(row: Readonly<Record<string, unknown>>): 'long' | 'short' | null {
  let side: 'long' | 'short' | null
  if (row.position !== null && row.position !== undefined) {
    const n = row.position === '' ? null : num(row.position)
    side = n === 0 ? 'short' : n === 1 ? 'long' : null
  } else {
    side = bitgetSide(row.holdSide)
  }
  if (side === null) return null
  const desc = row.positionDesc
  if (desc === null || desc === undefined) return side
  return typeof desc === 'string' && BITGET_HISTORY_SIDE_DESC[desc] === side ? side : null
}

/**
 * Open positions (verified by live capture 2026-06-11):
 *   POST /v1/trigger/trace/public/traderPosition {traderUid} → data: [...]
 * Works without auth even when the trader enables 未结仓位保护 (the blocked
 * order/currentList variant is the COPIER view, not this public one).
 * Bitget shows these to non-copiers with a 1h delay (spec §5.7) — the
 * caller stamps as_of = scraped_at − meta.positions_delay_hours.
 *
 * NOTE: the payload exposes margin (openMarginCount, quote units) but not
 * contract size / mark price / uPnL — those stay NULL (NULL-collapse, §6).
 */
export function parseBitgetPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  // Tier-D replaces the trader's whole open-position set, so an HTTP-200
  // business error (risk soft-block, `data: null`) must never parse as "flat".
  // traderPosition answers code "200" (live capture); the trace API family
  // answers "00000". Anything else is a failed fetch, not an empty book.
  const envelope = raw as Dict | null
  const code = envelope?.code
  if (code !== '200' && code !== '00000' && code !== 200) {
    throw new Error(`[bitget] positions returned a non-success API envelope (code=${String(code)})`)
  }
  const data = envelope?.data
  if (!Array.isArray(data)) {
    throw new Error('[bitget] positions returned a malformed envelope (data is not an array)')
  }
  const out: ParsedPosition[] = []
  for (const item of data as Dict[]) {
    const symbol = (item.symbolDisplayName ?? item.symbolId) as string | undefined
    if (!symbol) continue
    out.push({
      symbol: String(symbol),
      side: bitgetSide(item.holdSide ?? item.position),
      leverage: num(item.openLevel),
      // size = position margin in quote units (openMarginCount); Bitget does
      // not expose base-asset quantity on this endpoint.
      size: num(item.openMarginCount),
      entryPrice: num(item.avgPrice ?? item.openAvgPrice),
      markPrice: null,
      unrealizedPnl: null,
      raw: item,
    })
  }
  return out
}

// ── Histories (spec §2.3 incremental) ──

/** Deterministic natural-key hash for idempotent history upserts. */
export function dedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

/**
 * 历史带单 rows (POST /v1/trigger/trace/order/historyList, captured
 * 2026-06-11): orderNo is the stable natural key; openTime/closeTime are ms
 * epochs; netProfit = realized PnL after fees (achievedProfits = before).
 */
export function parseBitgetPositionHistory(raw: unknown, _ctx: ParseCtx): ParsedHistoryRow[] {
  const rows = ((raw as Dict)?.data as Dict)?.rows
  if (!Array.isArray(rows)) return []
  const out: ParsedHistoryRow[] = []
  for (const item of rows as Dict[]) {
    const symbolField =
      item.symbolDisplayName !== null && item.symbolDisplayName !== undefined
        ? 'data.rows[].symbolDisplayName'
        : item.productCode !== null && item.productCode !== undefined
          ? 'data.rows[].productCode'
          : 'data.rows[].symbolId'
    const symbol = (item.symbolDisplayName ?? item.productCode ?? item.symbolId) as
      | string
      | undefined
    if (!symbol) continue
    const parsedOpenedAt = iso(item.openTime)
    // Bitget uses 0 as an open/unfinished sentinel. It is not the Unix epoch
    // and must remain a partial row with no asserted lifecycle marker.
    const parsedClosedAt = iso(item.closeTime)
    const sourceFactId = sourceIdentity(item.orderNo)
    const sourceLifecycleMarker = parsedClosedAt === null ? null : sourceMarker(item.closeTime)
    const sourceReturn = num(item.returnRate)
    const parsedSide = bitgetHistorySide(item)
    const leverage = num(item.openLevel)
    const size = num(item.closeDealCount ?? item.openDealCount)
    const sizeField =
      item.closeDealCount !== null && item.closeDealCount !== undefined
        ? 'data.rows[].closeDealCount'
        : 'data.rows[].openDealCount'
    const entryPrice = num(item.openAvgPrice)
    const exitPrice = num(item.closeAvgPrice)
    const realizedPnl = num(item.netProfit)
    const fieldSources: ParsedPositionHistoryFieldSources = {}
    claimPositionField(fieldSources, 'sourceFactId', sourceFactId, 'data.rows[].orderNo')
    claimPositionField(
      fieldSources,
      'sourceLifecycleMarker',
      sourceLifecycleMarker,
      'data.rows[].closeTime'
    )
    claimPositionField(fieldSources, 'sourceReturn', sourceReturn, 'data.rows[].returnRate')
    claimPositionField(fieldSources, 'openedAt', parsedOpenedAt, 'data.rows[].openTime')
    claimPositionField(fieldSources, 'closedAt', parsedClosedAt, 'data.rows[].closeTime')
    claimPositionField(fieldSources, 'symbol', symbol, symbolField)
    claimPositionField(
      fieldSources,
      'side',
      parsedSide,
      item.position !== null && item.position !== undefined
        ? 'data.rows[].position'
        : 'data.rows[].holdSide'
    )
    claimPositionField(fieldSources, 'leverage', leverage, 'data.rows[].openLevel')
    claimPositionField(fieldSources, 'size', size, sizeField)
    claimPositionField(fieldSources, 'entryPrice', entryPrice, 'data.rows[].openAvgPrice')
    claimPositionField(fieldSources, 'exitPrice', exitPrice, 'data.rows[].closeAvgPrice')
    claimPositionField(fieldSources, 'realizedPnl', realizedPnl, 'data.rows[].netProfit')
    const limitations: ParsedPositionHistoryLimitation[] = []
    if (sourceFactId === null) limitations.push('source_fact_id_missing')
    if (sourceLifecycleMarker === null) limitations.push('source_lifecycle_marker_missing')
    if (parsedClosedAt === null) limitations.push('source_lifecycle_marker_partial')
    if (sourceReturn === null) limitations.push('source_return_missing')
    if (realizedPnl === null) limitations.push('source_realized_pnl_missing')
    out.push({
      kind: 'position_history',
      openedAt: parsedOpenedAt,
      closedAt: parsedClosedAt,
      symbol: String(symbol),
      side: parsedSide,
      leverage,
      size, // base-asset quantity
      entryPrice,
      exitPrice,
      // netProfit is the reviewed after-fee field. achievedProfits has a
      // different (pre-fee) methodology and must not silently impersonate it
      // when the net value is absent.
      realizedPnl,
      sourceFactId,
      sourceLifecycleMarker,
      sourceReturn,
      fieldSources,
      limitations,
      dedupeHash: sourceFactId
        ? dedupeHash('bitget_ph', sourceFactId)
        : dedupeHash('bitget_ph', symbol, item.openTime, item.closeTime, item.closeDealCount),
      raw: item,
    })
  }
  return out
}

/**
 * 跟单者 rows (POST /v1/trigger/trace/trader/followerList, captured
 * 2026-06-11): totalMargin = 累计投资额, totalProfit = 跟单者收益. The API
 * exposes no last-updated timestamp (the UI label is client-side), so ts =
 * ctx.scrapedAt. copierLabel is stored for dedupe only — NEVER rendered.
 */
export function parseBitgetCopiers(raw: unknown, ctx: ParseCtx): ParsedHistoryRow[] {
  return parseBitgetCopiersV1(raw, ctx)
}

export function parseBitgetHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  switch (kind) {
    case 'position_history':
      return parseBitgetPositionHistory(unwrapHistoryPage(raw), ctx)
    case 'copiers':
      return parseBitgetCopiersV1(raw, ctx)
    default:
      // orders: no public endpoint; transfers: 余额历史 removed from the UTA
      // UI and all candidates are auth-gated (verified 2026-06-11).
      throw new Error(`[bitget] history surface ${kind} not supported`)
  }
}

/**
 * UTA portfolio trader profile (board rows with type=2; verified by live
 * capture 2026-06-11). Endpoints keyed by portfolio_id (traders.meta):
 *   uta/details {portfolioId}                  → identity + 跟单者 block
 *   uta/performance {portfolioId, cycleTime}   → per-TF stats
 *   uta/cycleChartData {portfolioId, cycleTime}→ roiRows/pnlRows klines
 * UNIT QUIRK: roi is already percent but winRate/maxDrawDown are DECIMALS
 * (0.6052 = 60.52%) — unlike the trace family where all three are percent.
 */
function parseBitgetUtaProfile(
  bundle: { utaDetails?: Dict; utaPerformance?: Dict; utaChart?: Dict; timeframe?: number },
  ctx: ParseCtx
): ParsedProfile {
  const tf = (bundle.timeframe ?? 90) as Timeframe
  const det = ((bundle.utaDetails as Dict)?.data ?? null) as Dict | null
  const inner = (det?.detail ?? det?.publicDetail ?? null) as Dict | null
  const perf = ((bundle.utaPerformance as Dict)?.data ?? null) as Dict | null
  const chart = ((bundle.utaChart as Dict)?.data ?? null) as Dict | null

  const stats: ParsedStats[] = []
  if (perf) {
    const winRateDec = num(perf.winRate)
    const mddDec = num(perf.maxDrawDown)
    const extras: Record<string, unknown> = { bitget_trader_type: 2 }
    if (inner?.tradingDays !== undefined) extras.trading_days = int(inner.tradingDays)
    if (perf.lastOrderTime !== undefined) {
      const t = num(perf.lastOrderTime)
      if (t !== null) extras.last_order_time = new Date(t).toISOString()
    }
    if (inner?.curFollowCount !== undefined) extras.copier_count_current = int(inner.curFollowCount)
    if (inner?.maxFollowCount !== undefined) extras.copier_count_max = int(inner.maxFollowCount)
    // Account equity ("Total Equity" on the UTA card). Masked to "****" for
    // non-followers — num() returns null then, so this only lands when visible.
    if (perf.totalEquity !== undefined) {
      const eq = num(perf.totalEquity)
      if (eq !== null) extras.total_equity = eq
    }
    if (inner?.followProfit30d !== undefined) extras.copier_pnl_30d = num(inner.followProfit30d)

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: num(perf.roi), // already percent
      pnl: num(perf.profit),
      sharpe: null,
      mdd: mddDec === null ? null : mddDec * 100, // decimal → percent
      winRate: winRateDec === null ? null : winRateDec * 100, // decimal → percent
      winPositions: int(perf.profitTrades),
      totalPositions: int(perf.totalTrades),
      copierPnl: num(perf.followProfit),
      copierCount: int(inner?.curFollowCount),
      aum: num(inner?.aum),
      volume: null,
      profitShareRate: num(inner?.sharingRatio),
      holdingDurationAvgHours: null,
      tradingPreferences: (chart?.symbolDistributeDetail ?? null) as Dict | null,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  const roiPoints = klinePoints(chart?.roiRows)
  if (roiPoints.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPoints })
  const pnlPoints = klinePoints(chart?.pnlRows)
  if (pnlPoints.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPoints })

  return {
    stats,
    series,
    nickname: det ? ((det.displayName as string) ?? null) : null,
    avatarUrlOrigin: det ? ((det.headPic as string) ?? null) : null,
  }
}

/**
 * CFD portfolio profile (bitget_cfd; public probe 2026-11-20). Endpoints keyed
 * by portfolio_id (traders.meta), see index.ts getCfdProfile:
 *   mt5/public/details {portfolioId}                → identity + 跟单者 block
 *   mt5/public/performance {portfolioId, cycleTime} → the window's 表现 block
 * No series: mt5/public/cycleChartData is the since-inception cumulative curve
 * cut to the window, not a window series, and is not fetched.
 * Units as in the UTA family: roi is already percent, winRate/maxDrawDown are
 * DECIMALS ("0.2456" is the page's 最大回撤 24.56 %). Every value is the
 * exchange's own figure for the requested window; nothing is derived.
 * ./profile-capture-contract.ts declares which of them are profile evidence.
 */
function parseBitgetCfdProfile(
  bundle: { cfdDetails?: Dict; cfdPerformance?: Dict; timeframe?: number },
  ctx: ParseCtx
): ParsedProfile {
  const tf = (bundle.timeframe ?? 90) as Timeframe
  const det = ((bundle.cfdDetails as Dict)?.data ?? null) as Dict | null
  const inner = (det?.publicDetail ?? null) as Dict | null
  const perf = ((bundle.cfdPerformance as Dict)?.data ?? null) as Dict | null

  const stats: ParsedStats[] = []
  if (perf) {
    const winRateDec = num(perf.winRate)
    const mddDec = num(perf.maxDrawDown)
    const totalTrades = int(perf.totalTrades)
    const extras: Record<string, unknown> = {}
    if (inner?.tradingDays !== undefined) extras.trading_days = int(inner.tradingDays)
    const lastOrderTime = iso(perf.lastOrderTime)
    if (lastOrderTime !== null) extras.last_order_time = lastOrderTime
    if (inner?.curFollowCount !== undefined) extras.copier_count_current = int(inner.curFollowCount)
    if (inner?.maxFollowCount !== undefined) extras.copier_count_max = int(inner.maxFollowCount)
    // Masked to "****" unless the trader shows the balance — num() gives null then.
    const totalEquity = num(perf.totalEquity)
    if (totalEquity !== null) extras.total_equity = totalEquity
    if (inner?.followProfit30d !== undefined) extras.copier_pnl_30d = num(inner.followProfit30d)
    if (perf.lossTrades !== undefined) extras.loss_trades = int(perf.lossTrades)
    const avgProfit = num(perf.avgProfit)
    if (avgProfit !== null) extras.avg_profit = avgProfit
    const avgLoss = num(perf.avgLoss)
    if (avgLoss !== null) extras.avg_loss = avgLoss
    if (Array.isArray(inner?.labels)) {
      extras.style_labels = (inner.labels as Dict[])
        .map((label) => label.name)
        .filter((name): name is string => typeof name === 'string')
    }

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: num(perf.roi), // already percent
      pnl: num(perf.profit),
      sharpe: null,
      mdd: mddDec === null ? null : mddDec * 100, // decimal → percent
      // A window without trades reports winRate 0: an undefined rate, kept NULL.
      winRate: winRateDec === null || totalTrades === 0 ? null : winRateDec * 100,
      winPositions: int(perf.profitTrades),
      totalPositions: totalTrades,
      copierPnl: num(perf.followProfit),
      copierCount: int(inner?.curFollowCount),
      aum: num(inner?.aum),
      volume: null,
      profitShareRate: num(inner?.sharingRatio),
      holdingDurationAvgHours: null,
      tradingPreferences: null,
      extras,
    })
  }

  return {
    stats,
    series: [],
    nickname: det ? ((det.displayName as string) ?? null) : null,
    avatarUrlOrigin: det ? ((det.headPic as string) ?? null) : null,
  }
}
