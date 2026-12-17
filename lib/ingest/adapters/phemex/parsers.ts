/**
 * Phemex Futures copy-trading pure parsers — spec §7 #30 / §11.19.
 * Currency is USDT (sources.currency); copyTradeData money objects carry
 * their own {currency:'USD', amount} — kept verbatim in raw/extras.
 *
 * Number conventions (verified by live capture 2026-06-11): numerics are
 * STRINGS; rates (pnlRate30d/90d, tradeWinRate*, mdd*, profitShareRateRr,
 * chart value, symbol-metric value) are plain fractions ("0.4303" = 43.03%)
 * — we store percent, matching the other adapters. Timestamps are MS epochs
 * (UTC). avgPositionHoldTimeNs{tf}d is the SUM of hold time (ns) over the
 * window — stored raw in extras, never guessed into an average.
 *
 * Board model (spec §11.19 — 30/90 only, NO 7d): one endpoint serves both
 * TF boards. Every recommend row carries 30d AND 90d metric variants and
 * the site's TF dropdown is purely client-side (verified: switching TF
 * refires the identical request). Attempt-bound capture stores each page
 * verbatim; the parser selects the variant from the Tier-A window in
 * ParseCtx.timeframe, so parsing stays a pure function of stored RAW plus
 * the attempt's recorded window (spec §5.5). Pre-capture RAW is the composite
 * { board|aiList, timeframe } and still re-parses.
 *
 * Endpoint payload shapes (base api10.phemex.com/phemex-lb/public/data):
 *   leaderboard: GET v3/user/recommend?hideFullyCopied=false&keyword=
 *                  &pageNum&pageSize≤50&showChart&sortBy=
 *                → { data: { total, rows: [card...] } } (displayWeight order)
 *   AI traders:  GET v3/ai-trader/list?lang=en  → { data: [trader...] }
 *                tags ["AI_TRADER"] → trader_kind='bot', strategy='ai'
 *                (house carousel: Stoic Triad, Apex Fader, ... spec §11.19)
 *   profile bundle: { user, pnlRateChart, pnlChart, symbolMetric, timeframe }
 *     - v3/user?lang=en&userId=            accountData/tradeData/copyTradeData
 *     - user/pnl-rate-chart?period={30,90}&userId=   ROI chart
 *     - user/pnl-chart?period={30,90}&userId=        PNL chart
 *     - v3/user/symbol-metric?userId=      preference donut keyed '30d'/'90d'
 *   positions:   GET position/current/v2?pageNum&pageSize&userId
 *   history:     GET position/closed/v2?pageNum&pageSize&userId
 *   copiers:     no public copier table (aggregate Copiers' Profit only).
 *   Commentary tab: SKIPPED by design (spec §11.19).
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
import { positionEnvelopeRows } from '../../core/position-snapshot'

type Dict = Record<string, unknown>

/**
 * Phemex avatar CDN base (verified live 2026-12-17: the copy-trading page loads
 * `https://static.phemex.com/pubimg/` + the API's relative `avatar` path).
 */
export const PHEMEX_AVATAR_BASE = 'https://static.phemex.com/pubimg/'

/**
 * Resolve the API's `avatar` field to an absolute URL (#1551).
 * - absolute http(s) URLs are kept as-is;
 * - relative `prod/avatar/u-<userId>/...` paths are custom uploads and are
 *   prefixed with PHEMEX_AVATAR_BASE (a leading slash is stripped);
 * - anything else (bare hash filenames are exchange-wide default portraits,
 *   empty strings, non-strings) is null, so the UI keeps the initial-letter
 *   fallback, matching the #951 handling of other exchanges' defaults.
 */
export function phemexAvatarUrl(avatar: unknown): string | null {
  if (typeof avatar !== 'string') return null
  const trimmed = avatar.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  const path = trimmed.replace(/^\/+/, '')
  return path.startsWith('prod/avatar/') ? PHEMEX_AVATAR_BASE + path : null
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

/** Fraction → percent without float dust ("0.4303" → 43.03). */
function pct(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : Math.round(n * 1e6) / 1e4
}

/** Phemex epochs are MILLISECONDS. */
function iso(msEpoch: unknown): string | null {
  const n = num(msEpoch)
  return n === null || n <= 0 ? null : new Date(n).toISOString()
}

function data(payload: unknown): unknown {
  return (payload as Dict)?.data
}

function isAiTrader(item: Dict): boolean {
  return Array.isArray(item.tags) && (item.tags as unknown[]).includes('AI_TRADER')
}

/** posSide 'Long'/'Short' (fall back to side 'Buy'/'Sell'). */
function side(item: Dict): 'long' | 'short' | null {
  const ps = item.posSide
  if (ps === 'Long') return 'long'
  if (ps === 'Short') return 'short'
  if (item.side === 'Buy') return 'long'
  if (item.side === 'Sell') return 'short'
  return null
}

/** Money object {currency, amount} → number (amount only; currency in raw). */
function moneyAmount(v: unknown): number | null {
  if (!v || typeof v !== 'object') return null
  return num((v as Dict).amount)
}

interface LeaderboardComposite {
  board?: unknown
  aiList?: unknown
  timeframe?: number
}

/** Pick the per-TF variant of a metric family ('pnlRate' → pnlRate30d). */
function tfField(item: Dict, family: string, tf: number): unknown {
  return item[`${family}${tf}d`]
}

/** Board-row total balance / profit-share / min-copy → extras (逐图核对). */
function phemexBoardExtras(item: Dict, copyData: Dict): Record<string, unknown> | null {
  const ext: Record<string, unknown> = {}
  const totalBalance = num(item.totalBalance)
  if (totalBalance !== null) ext.total_balance = totalBalance
  const shareRate = num(copyData.profitShareRateRr)
  if (shareRate !== null) ext.profit_share_rate = shareRate
  const minCopy = moneyAmount(copyData.minCopyAmount)
  if (minCopy !== null) ext.min_copy_amount = minCopy
  return Object.keys(ext).length > 0 ? ext : null
}

function cardRow(item: Dict, positionalRank: number, tf: number): ParsedLeaderboardRow | null {
  if (item.userId === null || item.userId === undefined) return null
  const ai = isAiTrader(item)
  const copyData = (item.copyTradeData ?? {}) as Dict
  return {
    exchangeTraderId: String(item.userId),
    rank: positionalRank, // positional; re-anchored across pages by the caller
    nickname: (item.nickName as string) ?? null,
    avatarUrlOrigin: phemexAvatarUrl(item.avatar),
    walletAddress: null,
    traderKind: ai ? 'bot' : 'human',
    botStrategy: ai ? 'ai' : null,
    headlineRoi: pct(tfField(item, 'pnlRate', tf)),
    headlinePnl: num(tfField(item, 'pnl', tf)),
    headlineWinRate: pct(tfField(item, 'tradeWinRate', tf)),
    // Per-TF MDD (mdd{tf}d, fraction→pct) + AUM (absolute USD) — were raw-only,
    // so board-tier traders had no MDD/AUM (profile captured them for top-N).
    headlineMdd: pct(tfField(item, 'mdd', tf)),
    headlineAum: num(item.aum),
    headlineCopierCount: int(item.followerCount),
    // 逐图核对 image82: board carries total balance + profit-share + min-copy —
    // were raw-only, so board-tier traders lacked them (profile had them for top-N).
    headlineExtras: phemexBoardExtras(item, copyData),
    traderMeta: ai ? { ai_trader: true } : null,
    // Both TF variants, copier slots, profit share, star flag,
    // aiDescription... kept verbatim (spec §3 raw JSONB note).
    raw: { ...item, copyTradeData: copyData },
  }
}

/** Registered board field paths (lib/metric-trust.ts phemex_futures). */
export function phemexBoardFieldPath(metric: 'roi' | 'pnl', tf: 30 | 90): string {
  return `data.rows[].${metric === 'roi' ? 'pnlRate' : 'pnl'}${tf}d`
}

function boardWindow(value: unknown): 30 | 90 {
  if (value !== 30 && value !== 90) {
    throw new Error('[phemex] leaderboard parse needs the 30d or 90d window')
  }
  return value
}

/**
 * Three RAW shapes:
 *  - verbatim attempt-bound response { code, msg, data: { total, rows } }:
 *    window-agnostic (rows carry 30d and 90d variants), so the window is the
 *    Tier-A attempt's ctx.timeframe; non-null headlines claim their field path
 *  - legacy composite { board: <recommend resp>, timeframe } from the
 *    pre-capture stream
 *  - legacy composite { aiList: <ai-trader/list resp>, timeframe } for the
 *    house AI carousel (no longer captured; duplicates collapsed in staging)
 */
export function parsePhemexLeaderboardPage(raw: unknown, ctx: ParseCtx): ParsedLeaderboardPage {
  const composite = (raw ?? {}) as LeaderboardComposite & { code?: unknown; data?: unknown }
  const verbatim = composite.board === undefined && composite.aiList === undefined
  const tf = verbatim ? boardWindow(ctx.timeframe) : composite.timeframe === 90 ? 90 : 30

  let items: Dict[] = []
  let reportedTotal: number | null = null
  if (verbatim) {
    if (composite.code !== 0) {
      throw new Error(`[phemex] leaderboard response code ${String(composite.code)}`)
    }
    const d = data(composite) as Dict | null
    if (!Array.isArray(d?.rows)) {
      throw new Error('[phemex] leaderboard response must contain data.rows')
    }
    items = d.rows as Dict[]
    reportedTotal = int(d.total)
  } else if (composite.aiList !== undefined) {
    const list = data(composite.aiList)
    items = Array.isArray(list) ? (list as Dict[]) : []
  } else {
    const d = data(composite.board) as Dict | null
    items = Array.isArray(d?.rows) ? (d.rows as Dict[]) : []
    reportedTotal = int(d?.total)
  }

  const rows: ParsedLeaderboardRow[] = []
  for (let i = 0; i < items.length; i++) {
    const row = cardRow(items[i], i + 1, tf)
    if (!row) continue
    if (verbatim) {
      row.headlineMetricSources = {
        ...(row.headlineRoi === null
          ? {}
          : { roi: { fieldPath: phemexBoardFieldPath('roi', tf) } }),
        ...(row.headlinePnl === null
          ? {}
          : { pnl: { fieldPath: phemexBoardFieldPath('pnl', tf) } }),
      }
    }
    rows.push(row)
  }
  return { rows, reportedTotal }
}

interface ProfileBundle {
  user?: unknown
  pnlRateChart?: unknown
  pnlChart?: unknown
  symbolMetric?: unknown
  timeframe?: number
}

/** {rows:[{time ms, value}]} chart → series points. */
function chartPoints(
  payload: unknown,
  decode: (v: unknown) => number | null
): Array<{ ts: string; value: number }> {
  const d = data(payload) as Dict | null
  const rows = Array.isArray(d?.rows) ? (d.rows as Dict[]) : []
  const points: Array<{ ts: string; value: number }> = []
  for (const row of rows) {
    const ts = iso(row.time)
    const value = decode(row.value)
    if (ts === null || value === null) continue
    points.push({ ts, value })
  }
  return points
}

/**
 * Profile bundle, one per TF (30/90). All stats blocks in v3/user carry
 * per-TF field variants — genuinely TF-scoped (unlike most long-tail
 * sources whose overview blocks are all-time).
 */
export function parsePhemexProfile(raw: unknown, ctx: ParseCtx): ParsedProfile {
  const bundle = (raw ?? {}) as ProfileBundle
  const tf = (bundle.timeframe === 90 ? 90 : 30) as Timeframe
  const user = data(bundle.user) as Dict | null
  const account = (user?.accountData ?? null) as Dict | null
  const trade = (user?.tradeData ?? null) as Dict | null
  const copy = (user?.copyTradeData ?? null) as Dict | null
  const metric = data(bundle.symbolMetric) as Dict | null

  const stats: ParsedStats[] = []
  if (user) {
    const extras: Record<string, unknown> = {}
    if (account?.totalBalance !== undefined) extras.total_balance = num(account.totalBalance)
    if (account?.totalPnl !== undefined) extras.total_pnl = num(account.totalPnl)
    if (account?.totalPnlRate !== undefined) extras.total_roi = pct(account.totalPnlRate)
    if (user.followerCount !== undefined) extras.follower_count = int(user.followerCount)
    if (user.starTrader !== undefined) extras.star_trader = Boolean(user.starTrader)
    if (Array.isArray(user.tags) && (user.tags as unknown[]).length > 0) extras.tags = user.tags
    if (isAiTrader(user)) extras.ai_trader = true
    if (copy?.maxCopierCount !== undefined) extras.max_copier_slots = int(copy.maxCopierCount)
    if (copy?.copierTotalRealizedPnl !== undefined) {
      extras.copier_total_realized_pnl = moneyAmount(copy.copierTotalRealizedPnl)
    }
    // Min. Invest (最小跟单金额) — shown on the profile, was unextracted (逐图核对).
    if (copy?.minCopyAmount !== undefined) {
      extras.min_copy_amount = moneyAmount(copy.minCopyAmount)
    }
    if (Array.isArray(trade?.preferenceSymbols)) {
      extras.preference_symbols = trade.preferenceSymbols
    }
    if (trade?.totalTradeVolume !== undefined) {
      extras.total_trade_volume = num(trade.totalTradeVolume)
    }
    // Lifetime trade count + win rate (Phase A: were raw-only). Win rate is a
    // decimal fraction → ×100. Surface as lifetime_trades / lifetime_win_rate.
    if (trade?.totalTradeCount !== undefined) {
      extras.lifetime_trades = int(trade.totalTradeCount)
    }
    if (trade?.totalTradeWinRate !== undefined) {
      extras.lifetime_win_rate = pct(trade.totalTradeWinRate)
    }
    // avgPositionHoldTimeNs is the AVERAGE hold time PER position (ns) — verified
    // 2026-07-03 against stored data: ns/1e9/3600 gives sane per-position holds
    // (5.5h over 166 positions), whereas treating it as a SUM (÷ tradeCount) gave
    // an implausible ~2 min. (The old "SUM, raw" comment was a wrong assumption.)
    const holdNs = num(trade?.[`avgPositionHoldTimeNs${tf}d`])
    if (holdNs !== null) extras.position_hold_time_total_ns = holdNs
    const holdHours = holdNs !== null ? holdNs / 1e9 / 3600 : null

    const prefRows = metric?.[`${tf}d`]
    stats.push({
      timeframe: tf,
      asOf: ctx.scrapedAt,
      roi: pct(account?.[`pnlRate${tf}d`]),
      pnl: num(account?.[`pnl${tf}d`]),
      sharpe: null,
      mdd: pct(trade?.[`mdd${tf}d`]),
      winRate: pct(trade?.[`tradeWinRate${tf}d`]),
      winPositions: int(trade?.[`tradeWinCount${tf}d`]),
      totalPositions: int(trade?.[`tradeCount${tf}d`]),
      copierPnl: moneyAmount(copy?.[`copierRealizedPnl${tf}d`]),
      copierCount: int(copy?.copierCount),
      aum: num(account?.aum),
      volume: num(trade?.[`cptTradeVolume${tf}d`]),
      profitShareRate: pct(copy?.profitShareRateRr),
      holdingDurationAvgHours: holdHours, // avgPositionHoldTimeNs → hours (verified avg)
      tradingPreferences: Array.isArray(prefRows) ? { symbols: prefRows } : null,
      extras,
    })
  }

  const series: ParsedProfile['series'] = []
  const roiPoints = chartPoints(bundle.pnlRateChart, pct)
  if (roiPoints.length > 0) series.push({ timeframe: tf, metric: 'roi', points: roiPoints })
  const pnlPoints = chartPoints(bundle.pnlChart, num)
  if (pnlPoints.length > 0) series.push({ timeframe: tf, metric: 'pnl', points: pnlPoints })

  return {
    stats,
    series,
    nickname: user ? ((user.nickName as string) ?? null) : null,
    avatarUrlOrigin: user ? phemexAvatarUrl(user.avatar) : null,
  }
}

/** Current positions (GET position/current/v2, { total, rows }). */
export function parsePhemexPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  const rows = positionEnvelopeRows(
    'phemex',
    raw,
    (e) => e.code === 0,
    (e) => (e.data as Dict | null)?.rows
  )
  const out: ParsedPosition[] = []
  for (const item of rows) {
    if (!item.symbol) continue
    out.push({
      symbol: String(item.symbol),
      side: side(item),
      leverage: num(item.leverage),
      size: num(item.size),
      entryPrice: num(item.avgEntryPrice),
      markPrice: null, // not exposed; liquidationPrice kept in raw
      unrealizedPnl: num(item.unRealizedPnl), // absent on most rows → null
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
 * Historical positions (GET position/closed/v2): closed positions, newest
 * first; positionId + openedTime form the natural key (positionId alone is
 * NOT globally unique — small ids like 454410 recur across traders).
 */
export function parsePhemexPositionHistory(raw: unknown, _ctx: ParseCtx): ParsedHistoryRow[] {
  const d = data(raw) as Dict | null
  const rows = Array.isArray(d?.rows) ? (d.rows as Dict[]) : []
  const out: ParsedHistoryRow[] = []
  for (const item of rows) {
    if (!item.symbol) continue
    out.push({
      kind: 'position_history',
      openedAt: iso(item.openedTime),
      closedAt: iso(item.updatedTime),
      symbol: String(item.symbol),
      side: side(item),
      leverage: num(item.leverage),
      size: num(item.size),
      entryPrice: num(item.openPrice),
      exitPrice: num(item.closePrice),
      realizedPnl: num(item.realizedPnl),
      dedupeHash: dedupeHash('phemex_ph', item.positionId, item.symbol, item.openedTime),
      raw: item,
    })
  }
  return out
}

export function parsePhemexHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  switch (kind) {
    case 'position_history':
      return parsePhemexPositionHistory(raw, ctx)
    default:
      // no public order/transfer/copier-table surfaces (Commentary skipped).
      throw new Error(`[phemex] history surface ${kind} not supported`)
  }
}
