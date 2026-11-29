/**
 * OKX CEX copy-trading pure parsers (spec §7 #9).
 *
 * Unit ground truth (verified live 2026-06-12 from the SG VPS):
 *   - pnlRatio / winRatio are DECIMAL FRACTIONS → ×100
 *   - pnl / aum / margin / upl are USDT strings (ccy on every block)
 *   - public-pnl series is newest-first CUMULATIVE-from-window-start
 *     (oldest point = 0) → window totals = the newest point
 *   - public-stats profitDays+lossDays sum to exactly the lastDays window
 *     (7/30/90) — they are DAYS, not positions → extras, never win/total
 *   - subpositions-history closeTime/closeAvgPx may be "" on partially
 *     closed legs → null, never 0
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
  ParsedPositionHistoryFieldSources,
  ParsedPositionHistoryLimitation,
  ParsedProfile,
  ParsedStats,
  RankingTimeframe,
  Timeframe,
} from '../../core/types'
import { positionEnvelopeRows } from '../../core/position-snapshot'
import { parseOkxCopiersV1 } from './copier-parser-v1'

type Dict = Record<string, unknown>

/**
 * OKX `winRatio` is profitDays / (profitDays + lossDays) — a share of
 * profitable DAYS, not of trades (verified against production RAW, #630).
 * It is OKX's own native value, so it is kept as win_rate (never nulled or
 * re-derived) and its basis is recorded on every row that carries it, so the
 * UI can label it instead of letting users compare it with per-trade rates.
 * Sources without this key implicitly use the per-trade basis.
 */
export const OKX_WIN_RATE_BASIS = 'profitable_days' as const

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v !== 'number' && typeof v !== 'string') return null
  if (typeof v === 'string' && v.trim().length === 0) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Decimal fraction → canonical percent (0.7157 → 71.57). */
function pct(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : n * 100
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/** ms-epoch string → ISO; "" / 0 / garbage → null. */
function iso(v: unknown): string | null {
  const n = num(v)
  if (n === null || n <= 0) return null
  const parsed = new Date(n)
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

/** Deterministic natural-key hash for idempotent history upserts. */
export function dedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

function dataRows(block: unknown): Dict[] {
  const d = (block ?? {}) as { data?: unknown }
  return Array.isArray(d.data) ? (d.data as Dict[]) : []
}

// ── Leaderboard ──

/**
 * Board rows of one RAW page: the public-lead-traders response verbatim
 * ({code, data: [{dataVer, totalPage, ranks}]}, attempt-bound capture), or the
 * legacy normalized chunk ({timeframe, dataVer, board: {ranks}}).
 */
function boardRanks(raw: unknown): Dict[] {
  const payload = (raw ?? {}) as { board?: { ranks?: unknown }; data?: unknown }
  const block = Array.isArray(payload.data)
    ? (payload.data[0] as { ranks?: unknown } | undefined)
    : payload.board
  return Array.isArray(block?.ranks)
    ? (block.ranks as unknown[]).filter(
        (r): r is Dict => typeof r === 'object' && r !== null && !Array.isArray(r)
      )
    : []
}

export function parseOkxLeaderboardPage(raw: unknown, _ctx: ParseCtx): ParsedLeaderboardPage {
  const ranks = boardRanks(raw)
  // Only the verbatim response (data[0].ranks) matches the registered field
  // paths; the legacy normalized chunk claims no lineage.
  const verbatim = Array.isArray((raw as { data?: unknown } | null)?.data)

  const rows: ParsedLeaderboardRow[] = []
  for (let i = 0; i < ranks.length; i++) {
    const item = ranks[i]
    const code = str(item.uniqueCode)
    if (!code) continue
    const headlineRoi = pct(item.pnlRatio) // last-90d figures (board native TF)
    const headlinePnl = num(item.pnl)
    const headlineWinRate = pct(item.winRatio)
    rows.push({
      exchangeTraderId: code,
      rank: i + 1, // board order within the chunk; Tier-A re-anchors
      nickname: str(item.nickName),
      avatarUrlOrigin: str(item.portLink),
      walletAddress: null,
      traderKind: 'human',
      botStrategy: null,
      headlineRoi,
      headlinePnl,
      headlineMetricSources: verbatim
        ? {
            ...(headlineRoi === null ? {} : { roi: { fieldPath: 'data[0].ranks[].pnlRatio' } }),
            ...(headlinePnl === null ? {} : { pnl: { fieldPath: 'data[0].ranks[].pnl' } }),
          }
        : {},
      headlineWinRate,
      ...(headlineWinRate === null
        ? {}
        : { headlineExtras: { win_rate_basis: OKX_WIN_RATE_BASIS } }),
      // Board carries aum (absolute USD) — was raw-only. (OKX CEX is geo-blocked
      // → no MDD on board; forward fix, effective once a VPS region reaches it.)
      headlineAum: num(item.aum),
      // copyTraderNum (copier count) is a REAL value on the board row — was
      // raw-only, so copier_count showed 0% while copier_pnl (profile) had 95%
      // (audit 2026-07-03). Lift it so all okx traders get the copier count.
      headlineCopierCount:
        num(item.copyTraderNum) === null ? null : Math.round(num(item.copyTraderNum)!),
      traderMeta: null,
      // leadDays / pnlRatios sparkline / traderInsts — board-card extras kept
      // verbatim in raw (spec §3 raw JSONB note).
      raw: item,
    })
  }
  return { rows, reportedTotal: null } // endpoint reports pages, not rows
}

/**
 * Board-level free series (spec §13.1): each board row embeds `pnlRatios` =
 * {beginTs(ms str), pnlRatio(decimal str)} — a cumulative ROI sparkline for
 * the board's native window, so EVERY ranked trader gets a chart with no
 * extra fetch (the richer full series still arrives later via the profile
 * crawl's public-pnl endpoint and overwrites by ts on conflict). Values are
 * decimal fractions (×100), matching the board headline ROI. Tier-A only
 * crawls OKX's native TF (90), so `timeframe` is the correct window.
 */
export function parseOkxLeaderboardSeries(
  raw: unknown,
  _ctx: ParseCtx,
  timeframe: RankingTimeframe
): Map<string, BoardSeriesBlock[]> {
  const out = new Map<string, BoardSeriesBlock[]>()
  for (const item of boardRanks(raw)) {
    const code = str(item.uniqueCode)
    if (!code) continue
    const ratios = Array.isArray(item.pnlRatios) ? (item.pnlRatios as Dict[]) : []
    const points = ratios
      .map((p) => ({ t: num(p.beginTs), value: pct(p.pnlRatio) }))
      .filter((p): p is { t: number; value: number } => p.t !== null && p.t > 0 && p.value !== null)
      .sort((a, b) => a.t - b.t)
      .map((p) => ({ ts: new Date(p.t).toISOString(), value: p.value }))
    if (points.length > 0) out.set(code, [{ timeframe, metric: 'roi', points }])
  }
  return out
}

// ── Profile (stats + cumulative pnl/roi series + coin preferences) ──

interface ProfileBundle {
  timeframe?: number
  stats?: unknown
  pnl?: unknown
  preference?: unknown
}

export function parseOkxProfile(raw: unknown, ctx: ParseCtx): ParsedProfile {
  const bundle = (raw ?? {}) as ProfileBundle
  const tf = ((bundle.timeframe === 0 ? 90 : bundle.timeframe) ?? 90) as Timeframe
  const s = dataRows(bundle.stats)[0] ?? null
  const points = dataRows(bundle.pnl)
  const preference = dataRows(bundle.preference)

  // newest-first cumulative series → sort ascending; totals = newest point.
  const asc = [...points]
    .map((p) => ({ ts: num(p.beginTs), pnl: num(p.pnl), roi: pct(p.pnlRatio) }))
    .filter((p): p is { ts: number; pnl: number | null; roi: number | null } => p.ts !== null)
    .sort((a, b) => a.ts - b.ts)
  const newest = asc.length > 0 ? asc[asc.length - 1] : null

  const stats: ParsedStats[] = []
  if (s || newest) {
    const profitDays = num(s?.profitDays)
    const lossDays = num(s?.lossDays)
    const extras: Record<string, unknown> = {}
    if (profitDays !== null) extras.profit_days = profitDays
    if (lossDays !== null) extras.loss_days = lossDays
    const investAmt = num(s?.investAmt)
    if (investAmt !== null) extras.invest_amt = investAmt
    const avgNotional = num(s?.avgSubPosNotional)
    if (avgNotional !== null) extras.avg_subpos_notional = avgNotional
    const winRate = pct(s?.winRatio)
    if (winRate !== null) extras.win_rate_basis = OKX_WIN_RATE_BASIS

    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: newest?.roi ?? null,
      pnl: newest?.pnl ?? null,
      sharpe: null,
      mdd: null, // not exposed on the public API
      winRate,
      winPositions: null, // profitDays/lossDays are DAYS — kept in extras
      totalPositions: null,
      copierPnl: num(s?.curCopyTraderPnl),
      copierCount: null, // lives on the board row (entries.raw)
      aum: null,
      volume: null,
      profitShareRate: null,
      holdingDurationAvgHours: null,
      tradingPreferences:
        preference.length > 0
          ? {
              coins: preference.map((p) => ({ ccy: str(p.ccy), ratio: num(p.ratio) })),
            }
          : null,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  const roiPoints = asc
    .filter((p) => p.roi !== null)
    .map((p) => ({ ts: new Date(p.ts).toISOString(), value: p.roi! }))
  if (roiPoints.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPoints })
  const pnlPoints = asc
    .filter((p) => p.pnl !== null)
    .map((p) => ({ ts: new Date(p.ts).toISOString(), value: p.pnl! }))
  if (pnlPoints.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPoints })

  return { stats, series, nickname: null, avatarUrlOrigin: null } // identity stays board-fed
}

// ── Positions (public-current-subpositions) ──

export function parseOkxPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  // getPositions wraps fetchData's payload (code '0' already enforced) as
  // { data }; a non-array data is still a failed fetch, not a flat book.
  const rows = positionEnvelopeRows(
    'okx',
    raw,
    (e) => e.code === undefined || e.code === '0',
    (e) => e.data
  )
  const out: ParsedPosition[] = []
  for (const item of rows) {
    const symbol = str(item.instId)
    if (!symbol) continue
    out.push({
      symbol,
      side: str(item.posSide),
      leverage: num(item.lever),
      size: num(item.subPos),
      entryPrice: num(item.openAvgPx),
      markPrice: num(item.markPx),
      unrealizedPnl: num(item.upl),
      raw: item,
    })
  }
  return out
}

// ── Histories ──

/** Closed lead positions; subPosId is the stable natural key. */
export function parseOkxPositionHistory(raw: unknown, _ctx: ParseCtx): ParsedHistoryRow[] {
  const rows = dataRows(raw)
  const traderIdentity = sourceIdentity((raw as Dict | null)?.historyTraderIdentity)
  if (rows.length > 0 && traderIdentity === null) {
    throw new Error('[okx] position history is missing trader identity')
  }
  const out: ParsedHistoryRow[] = []
  for (const item of rows) {
    const symbol = str(item.instId)
    if (!symbol) continue
    const subPositionId = sourceIdentity(item.subPosId)
    const sourceFactId =
      traderIdentity !== null && subPositionId !== null
        ? JSON.stringify([traderIdentity, subPositionId])
        : null
    const sourceReturn = num(item.pnlRatio)
    const openedAt = iso(item.openTime)
    const closedAt = iso(item.closeTime)
    const sourceLifecycleMarker = closedAt === null ? null : sourceMarker(item.closeTime)
    const parsedSide = str(item.posSide)
    const leverage = num(item.lever)
    const size = num(item.subPos)
    const entryPrice = num(item.openAvgPx)
    const exitPrice = num(item.closeAvgPx)
    const realizedPnl = num(item.pnl)
    const fieldSources: ParsedPositionHistoryFieldSources = {}
    claimPositionField(
      fieldSources,
      'sourceFactId',
      sourceFactId,
      'historyTraderIdentity',
      'data[].subPosId'
    )
    claimPositionField(
      fieldSources,
      'sourceLifecycleMarker',
      sourceLifecycleMarker,
      'data[].closeTime'
    )
    claimPositionField(fieldSources, 'sourceReturn', sourceReturn, 'data[].pnlRatio')
    claimPositionField(fieldSources, 'openedAt', openedAt, 'data[].openTime')
    claimPositionField(fieldSources, 'closedAt', closedAt, 'data[].closeTime')
    claimPositionField(fieldSources, 'symbol', symbol, 'data[].instId')
    claimPositionField(fieldSources, 'side', parsedSide, 'data[].posSide')
    claimPositionField(fieldSources, 'leverage', leverage, 'data[].lever')
    claimPositionField(fieldSources, 'size', size, 'data[].subPos')
    claimPositionField(fieldSources, 'entryPrice', entryPrice, 'data[].openAvgPx')
    claimPositionField(fieldSources, 'exitPrice', exitPrice, 'data[].closeAvgPx')
    claimPositionField(fieldSources, 'realizedPnl', realizedPnl, 'data[].pnl')
    const limitations: ParsedPositionHistoryLimitation[] = []
    if (sourceFactId === null) limitations.push('source_fact_id_missing')
    if (sourceLifecycleMarker === null) limitations.push('source_lifecycle_marker_missing')
    if (closedAt === null) limitations.push('source_lifecycle_marker_partial')
    if (sourceReturn === null) limitations.push('source_return_missing')
    if (realizedPnl === null) limitations.push('source_realized_pnl_missing')
    out.push({
      kind: 'position_history',
      openedAt,
      closedAt,
      symbol,
      side: parsedSide,
      leverage,
      size,
      entryPrice,
      exitPrice,
      realizedPnl,
      sourceFactId,
      sourceLifecycleMarker,
      sourceReturn,
      fieldSources,
      limitations,
      dedupeHash:
        subPositionId !== null
          ? dedupeHash('okx_ph', traderIdentity, subPositionId)
          : dedupeHash(
              'okx_ph',
              'fallback',
              traderIdentity,
              symbol,
              parsedSide,
              openedAt,
              closedAt,
              size,
              entryPrice,
              exitPrice,
              realizedPnl
            ),
      raw: item,
    })
  }
  return out
}

/**
 * public-copy-traders: one aggregate block + a top-10 copyTraders list.
 * nickName is stored for dedupe/aggregates only, NEVER rendered (spec §6
 * copier PII; sources row pins copier_table_depth='top10').
 */
export function parseOkxCopiers(raw: unknown, ctx: ParseCtx): ParsedHistoryRow[] {
  return parseOkxCopiersV1(raw, ctx)
}

export function parseOkxHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  switch (kind) {
    case 'position_history':
      return parseOkxPositionHistory(raw, ctx)
    case 'copiers':
      return parseOkxCopiersV1(raw, ctx)
    default:
      // order-level records and transfers are not exposed publicly.
      throw new Error(`[okx] history surface ${kind} not supported`)
  }
}
