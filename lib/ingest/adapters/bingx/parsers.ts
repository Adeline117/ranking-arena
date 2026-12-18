/**
 * BingX pure parsers (spec §11.12) — work on stored RAW payloads only
 * (re-parse guarantee, spec §5.5).
 *
 * One adapter serves bingx_futures + bingx_spot via src.meta.boardKey. v1
 * crawls only the Perpetual product (conditions exchangeId=2). The board
 * endpoint (POST trader/search) returns an exceptionally rich row whose
 * `rankStat` carries EVERY metric for ALL periods at once (winRate7d/30d/90d,
 * sharpe7d/30d/90d, maxDrawDown{7,30,90}d, cumulativeProfitLoss{7,30,90}d,
 * strRecent{7,30,90}DaysRate, riskLevel{7,30,90}Days = the 1-10 risk rating,
 * spec §11.12) — so a single board crawl yields complete per-TF trader_stats.
 *
 * The board is signed (per-request `sign` header over body+headers, host
 * rotates qq-os.com↔we-api.com) — the adapter harvests the live signed
 * request via the page and replays pages; the parser is unaffected.
 *
 * Verified by live capture 2026-06-11 (bingx-*-debug scripts, deleted).
 */

import { createHash } from 'crypto'
import type {
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedPosition,
  RankingTimeframe,
} from '../../core/types'
import { PositionsHiddenError, positionEnvelopeRows } from '../../core/position-snapshot'
import { parseBingxCopiersV1 } from './copier-parser-v1'

type Dict = Record<string, unknown>

/** Stable natural identity for idempotent record upserts (spec §2.3). */
function dedupeHash(...fields: unknown[]): string {
  return createHash('sha1')
    .update(fields.map((f) => String(f ?? '')).join('|'))
    .digest('hex')
}

/** bingx timestamps are "2026-07-02T18:03:39.000+0800" (ISO w/ offset). */
function isoTime(v: unknown): string | null {
  if (typeof v !== 'string' || v === '') return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/** "30X" → 30; "10" → 10. */
function parseLeverage(v: unknown): number | null {
  if (typeof v === 'string') return num(v.replace(/[xX]/g, ''))
  return num(v)
}

/** bingx order side Bid=Buy / Ask=Sell. */
function orderSide(v: unknown): string | null {
  if (v === 'Bid') return 'Buy'
  if (v === 'Ask') return 'Sell'
  return typeof v === 'string' && v ? v : null
}

function recordRows(raw: unknown): Dict[] {
  const data = (raw as Dict)?.data as Dict | undefined
  const list = data?.result ?? data?.searchResult
  return Array.isArray(list) ? (list as Dict[]) : []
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

/** Parse a display rate like "+1,052.28%" or "-3.20%" → 1052.28 / -3.2. */
function parseDisplayPct(v: unknown): number | null {
  if (typeof v !== 'string') return num(v)
  const cleaned = v.replace(/[%,\s]/g, '')
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/** Decimal fraction (0.5263 = 52.63%). */
function pct(v: unknown): number | null {
  const n = num(v)
  return n === null ? null : n * 100
}

const RATE_KEY: Record<number, string> = {
  7: 'strRecent7DaysRate',
  30: 'strRecent30DaysRate',
  90: 'strRecent90DaysRate',
}
const CUM_PNL_KEY: Record<number, string> = {
  7: 'cumulativeProfitLoss7d',
  30: 'cumulativeProfitLoss30d',
  90: 'cumulativeProfitLoss90d',
}
const WIN_KEY: Record<number, string> = { 7: 'winRate7d', 30: 'winRate30d', 90: 'winRate90d' }

/** Unwrap the {search, timeframe} envelope the adapter stores in RAW (the TF
 *  is carried with the payload so the parser is pure and re-parseable — the
 *  rankStat holds all periods, so the TF can't come from the payload alone). */
function unwrap(payload: unknown): { search: unknown; timeframe: number | null } {
  const p = payload as Dict
  if (p && typeof p === 'object' && 'search' in p) {
    return { search: p.search, timeframe: num(p.timeframe) }
  }
  return { search: payload, timeframe: null }
}

function results(search: unknown): Dict[] {
  const data = (search as Dict)?.data as Dict | undefined
  const list = data?.result
  return Array.isArray(list) ? (list as Dict[]) : []
}

/**
 * A BingX board row is one copy-trading ACCOUNT, not one user: a user (uid)
 * can lead several accounts (apiIdentity), each its own card with its own
 * figures and its own copy button (#711: 7 of 1,005 uids led two accounts on
 * 2026-12-03). The ranked identity is therefore the account,
 * "{uid}_{apiIdentity}", exactly the string the board reports at
 * traderAccountGradeVO.uidAndApi.
 *
 * Both parts are snowflake ids of up to 19 digits, beyond Number's exact
 * range: the bare JSON numbers trader.uid / rankStat.apiIdentity arrive
 * rounded. The id is only ever handled as a string, never through Number.
 */
export interface BingxAccountId {
  uid: string
  apiIdentity: string
}

const BINGX_ACCOUNT_ID = /^([0-9]{1,20})_([0-9]{1,20})$/

/** Split "{uid}_{apiIdentity}"; anything else is refused, never repaired. */
export function parseBingxAccountId(value: unknown): BingxAccountId {
  const match = typeof value === 'string' ? BINGX_ACCOUNT_ID.exec(value) : null
  if (!match) {
    throw new TypeError(
      '[bingx] account id must be "{uid}_{apiIdentity}": two digit runs joined by one underscore'
    )
  }
  return { uid: match[1], apiIdentity: match[2] }
}

/** True for an account id; false for a pre-#711 trader stored by bare uid. */
export function isBingxAccountId(value: string): boolean {
  return BINGX_ACCOUNT_ID.test(value)
}

/** Where the board reports each window's ranked metric (lib/metric-trust.ts). */
export function bingxBoardFieldPath(metric: 'roi' | 'pnl', tf: RankingTimeframe): string {
  return metric === 'roi'
    ? `data.result[].rankStat.${RATE_KEY[tf]}`
    : `data.result[].rankStat.${CUM_PNL_KEY[tf]}`
}

function boardWindow(value: unknown): RankingTimeframe {
  if (value !== 7 && value !== 30 && value !== 90) {
    throw new Error('[bingx] leaderboard parse needs the 7d, 30d or 90d window')
  }
  return value
}

/**
 * trader/search page → rows. headline metrics use the requested TF's fields;
 * the full rankStat (every period) + risk rating land on traderMeta/raw so
 * the per-TF profile-stats requirement is met from the board crawl alone.
 * apiIdentity is the profile routing key (kept on traderMeta). Two RAW shapes:
 * the verbatim attempt-bound response, and the legacy {search, timeframe}
 * envelope.
 */
export function parseBingxLeaderboardPage(payload: unknown, ctx: ParseCtx): ParsedLeaderboardPage {
  const legacy = payload !== null && typeof payload === 'object' && 'search' in (payload as Dict)
  return legacy ? parseLegacyBoardEnvelope(payload, ctx) : parseVerbatimBoardPage(payload, ctx)
}

/**
 * Verbatim attempt-bound response { code, data: { result, total } } (#711).
 * The board is window-agnostic (every row carries the 7/30/90-day variants),
 * so the window is the Tier-A attempt's ctx.timeframe. 7D and 90D are the
 * same members in the same order as the 30-day board the request asks for,
 * with that window's figures: they are not separately ranked boards.
 *
 * Strict: a row without a well-formed traderAccountGradeVO.uidAndApi fails
 * the page. Its identity cannot be read exactly from anything else.
 */
function parseVerbatimBoardPage(payload: unknown, ctx: ParseCtx): ParsedLeaderboardPage {
  const root = (payload ?? {}) as Dict
  if (root.code !== 0) {
    throw new Error(`[bingx] leaderboard response code ${String(root.code)}`)
  }
  const data = root.data as Dict | null | undefined
  if (!data || !Array.isArray(data.result)) {
    throw new Error('[bingx] leaderboard response must contain data.result')
  }
  const tf = boardWindow(ctx.timeframe)
  const list = data.result as Dict[]
  const rows: ParsedLeaderboardRow[] = []
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const gradeVO = (item?.traderAccountGradeVO ?? {}) as Dict
    const account = parseBingxAccountId(gradeVO.uidAndApi)
    const row = boardRow(item, i, tf, `${account.uid}_${account.apiIdentity}`, account.apiIdentity)
    row.headlineMetricSources = {
      ...(row.headlineRoi === null ? {} : { roi: { fieldPath: bingxBoardFieldPath('roi', tf) } }),
      ...(row.headlinePnl === null ? {} : { pnl: { fieldPath: bingxBoardFieldPath('pnl', tf) } }),
    }
    rows.push(row)
  }
  return { rows, reportedTotal: int(data.total) }
}

/**
 * Pre-#711 RAW: the {search, timeframe} envelope of the legacy stream, whose
 * traders were stored by bare uid. Re-parsing it keeps that identity, so old
 * RAW still reads as it was written; those rows are not migrated to account
 * ids and age out on their own.
 */
function parseLegacyBoardEnvelope(payload: unknown, ctx: ParseCtx): ParsedLeaderboardPage {
  const { search, timeframe } = unwrap(payload)
  const tf = (timeframe ?? (Number(ctx.meta?.timeframe) || 30)) as RankingTimeframe
  const rows: ParsedLeaderboardRow[] = []
  const list = results(search)
  for (let i = 0; i < list.length; i++) {
    const item = list[i]
    const trader = (item.trader ?? {}) as Dict
    const rankStat = (item.rankStat ?? {}) as Dict
    // uid + apiIdentity are snowflake ids > 2^53: the bare JSON numbers arrive
    // rounded, so the exact values come from traderAccountGradeVO.uidAndApi.
    const gradeVO = (item.traderAccountGradeVO ?? {}) as Dict
    const uidAndApi =
      typeof gradeVO.uidAndApi === 'string' && gradeVO.uidAndApi.includes('_')
        ? gradeVO.uidAndApi.split('_')
        : null
    const uid = uidAndApi?.[0] ?? trader.uidStr ?? trader.uid
    if (uid === null || uid === undefined) continue
    const apiIdentity =
      uidAndApi?.[1] ?? (rankStat.apiIdentity !== undefined ? String(rankStat.apiIdentity) : null)
    rows.push(boardRow(item, i, tf, String(uid), apiIdentity))
  }
  const total = int(((search as Dict)?.data as Dict | undefined)?.total)
  return { rows, reportedTotal: total }
}

/** One board row's canonical fields for the window `tf`. */
function boardRow(
  item: Dict,
  index: number,
  tf: RankingTimeframe,
  exchangeTraderId: string,
  apiIdentity: string | null
): ParsedLeaderboardRow {
  const trader = (item.trader ?? {}) as Dict
  const rankStat = (item.rankStat ?? {}) as Dict
  // Only TF-INDEPENDENT routing facts belong on traderMeta (it is one row per
  // trader). apiIdentity routes the detail page; the per-TF risk rating
  // (riskLevel{7,30,90}Days, spec §11.12) is preserved in raw.rankStat and
  // belongs in per-TF trader_stats.extras, NOT here.
  const traderMeta: Record<string, unknown> = {}
  if (apiIdentity) traderMeta.bingx_api_identity = apiIdentity
  return {
    exchangeTraderId,
    rank: index + 1, // sorted list; re-anchored across pages by the caller
    nickname: typeof trader.nickName === 'string' ? trader.nickName : null,
    avatarUrlOrigin: typeof trader.avatar === 'string' ? trader.avatar : null,
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    headlineRoi: parseDisplayPct(rankStat[RATE_KEY[tf]]),
    headlinePnl: num(rankStat[CUM_PNL_KEY[tf]]),
    headlineWinRate: pct(rankStat[WIN_KEY[tf]]),
    // Board IS the stats substrate (profile pass deferred) — the rankStat row
    // carries the full superset. Backfill the per-TF risk/size columns into
    // trader_stats (publish headline upsert), matching the blofin pattern:
    // mdd/sharpe are per-TF; equity (AUM) + follower count are TF-independent.
    headlineMdd: pct(rankStat[`maxDrawDown${tf}d`]),
    headlineSharpe: num(rankStat[`sharpe${tf}d`]),
    headlineAum: parseDisplayPct(rankStat.equity),
    headlineCopierCount: int(parseDisplayPct(rankStat.strFollowerNum)),
    // followerEarning = copier PnL, on every board row — was only in
    // extras.copier_earnings, so the typed copier_pnl column read 0% (audit
    // 2026-07-03). Lift to the typed column too so it surfaces uniformly.
    headlineCopierPnl: parseDisplayPct(rankStat.followerEarning),
    headlineWinPositions: int(rankStat.profitablePositionCount),
    headlineTotalPositions: int(rankStat.totalPositionCount),
    // Rich rankStat superset → trader_stats.extras (surfaced by the metric
    // registry / meta strip with no UI changes). TF-independent overall stats.
    headlineExtras: bingxBoardExtras(rankStat, tf),
    traderMeta: Object.keys(traderMeta).length > 0 ? traderMeta : null,
    raw: item,
  }
}

/** Rich rankStat fields → trader_stats.extras (mapped to existing registry /
 *  meta-strip keys, so they surface with zero UI change). Amount fields are
 *  comma-formatted strings; lastTradeTime is already ISO. Returns null when
 *  nothing parses so the publish upsert leaves extras untouched. */
function bingxBoardExtras(rankStat: Dict, tf: RankingTimeframe): Record<string, unknown> | null {
  const ext: Record<string, unknown> = {}
  const avgProfit = parseDisplayPct(rankStat.avgProfitAmount)
  if (avgProfit !== null) ext.avg_profit = avgProfit
  const avgLoss = parseDisplayPct(rankStat.avgLossAmount)
  if (avgLoss !== null) ext.avg_loss = avgLoss
  const tpw = num(rankStat.weeklyTradeFrequency)
  if (tpw !== null) ext.trades_per_week = tpw
  const td = int(rankStat.tradeDays)
  if (td !== null) ext.trading_days = td
  const ltt = rankStat.lastTradeTime
  if (typeof ltt === 'string' && !Number.isNaN(Date.parse(ltt))) ext.last_trade_time = ltt
  // Per-TF risk rating 1-10 (spec §11.12) — flagged Arena-Score feature. The
  // board row IS the stats substrate; riskLevel{tf}Days lives in rankStat. The
  // registry already has the `risk_rating` key — this just wires it through.
  const risk = int(rankStat[`riskLevel${tf}Days`])
  if (risk !== null) ext.risk_rating = risk
  // 盈亏比 + 累计交易数 (Phase A: were raw-only). pnlRateU can be "+∞"/"-∞"
  // for no-loss/no-win traders → num() returns null (NULL-collapse), never a bad value.
  const pnlRatio = num(rankStat.pnlRateU)
  if (pnlRatio !== null) ext.pnl_ratio = pnlRatio
  const lifetimeTrades = int(rankStat.totalTransactions)
  if (lifetimeTrades !== null) ext.lifetime_trades = lifetimeTrades
  // 逐图核对 image62: the "profile" block fields are ALL already in the board
  // rankStat (81 keys) — they only needed promoting. Principal / avg-holding /
  // cumulative-copiers / earnings / tenure / loss-count / max-slots / growth.
  const principal = num(rankStat.equity)
  if (principal !== null) ext.principal = principal
  const holdSecs = num(rankStat.avgHoldTime)
  if (holdSecs !== null) ext.avg_hold_time_hours = Math.round((holdSecs / 3600) * 100) / 100
  const cumCopiers = int(rankStat.strAccFollowerNum)
  if (cumCopiers !== null) ext.copier_count_history = cumCopiers
  const totalEarnings = parseDisplayPct(rankStat.totalEarnings)
  if (totalEarnings !== null) ext.total_earnings = totalEarnings
  const followerEarning = parseDisplayPct(rankStat.followerEarning)
  if (followerEarning !== null) ext.copier_earnings = followerEarning
  const tenure = int(rankStat.daysSinceBecameTrader)
  if (tenure !== null) ext.trader_tenure_days = tenure
  const lossCount = int(rankStat.lossCount)
  if (lossCount !== null) ext.loss_trades = lossCount
  const maxFollowers = int(rankStat.maxFollowerNum)
  if (maxFollowers !== null) ext.max_copier_slots = maxFollowers
  const growth30d = int(rankStat.recent30DayFollowerNumChange)
  if (growth30d !== null) ext.copier_growth_30d = growth30d
  const following = num(rankStat.followingAmount)
  if (following !== null) ext.following_amount = following
  return Object.keys(ext).length > 0 ? ext : null
}

/** All-period sharpe/mdd/risk extractor for the (future) profile pass — kept
 *  here so the per-TF stats logic lives with the row shape it parses. */
export function bingxPerTfExtras(rankStat: Dict, tf: RankingTimeframe): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  const sharpe = num(rankStat[`sharpe${tf}d`])
  if (sharpe !== null) extras.sharpe = sharpe
  const mdd = pct(rankStat[`maxDrawDown${tf}d`])
  if (mdd !== null) extras.mdd = mdd
  const risk = int(rankStat[`riskLevel${tf}Days`])
  if (risk !== null) extras.risk_rating = risk
  return extras
}

// ── Record surfaces (headful-harvested 2026-07-02, spec §17/18) ──────────────
// Detail SPA: bingx.com/en/CopyTrading/{uid}?accountEnum=BINGX_SWAP_FUTURES&
//   apiIdentity={apiIdentity}. Signed GET endpoints (api-app host):
//   .../copy-trade-processor/trader-open/current-position → open positions
//   .../copy-trade-processor/trader-open/history-order     → order/trade records
//   .../copy-trade-processor/trader-open/followers         → copiers (aggregate)
//   .../copy-trade-processor/trader-open/transfer-detail   → fund transfers
// The `sign` header covers the URL query (verified: mutating pageId → code
// 100005), so pages can't be replayed — the adapter captures the browser's own
// signed response per surface. Parsers stay pure over the stored RAW.

/**
 * A trader with position display switched off answers `code: 0` with
 * `data: { searchResult: true }` and nothing else; a flat book is
 * `data: { result: [], total: 0, pageId, searchResult }` (production RAW,
 * 2026-12-18, #1616). Only that exact shape counts as hidden.
 */
function bingxPositionsHidden(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const envelope = raw as Dict
  const data = envelope.data
  if (envelope.code !== 0 || !data || typeof data !== 'object' || Array.isArray(data)) return false
  const keys = Object.keys(data)
  return keys.length === 1 && keys[0] === 'searchResult' && (data as Dict).searchResult === true
}

/** Current open positions → ParsedPosition[] (data.result[]). */
export function parseBingxPositions(raw: unknown, _ctx: ParseCtx): ParsedPosition[] {
  if (bingxPositionsHidden(raw)) throw new PositionsHiddenError('bingx', 'searchResult only')
  const list = positionEnvelopeRows(
    'bingx',
    raw,
    (e) => e.code === 0,
    (e) => (e.data as Dict | null)?.result
  )
  const out: ParsedPosition[] = []
  for (const item of list) {
    const symbol = typeof item.symbol === 'string' ? item.symbol : null
    if (!symbol) continue
    out.push({
      symbol,
      side: typeof item.positionSide === 'string' ? item.positionSide : null,
      leverage: parseLeverage(item.leverageNum ?? item.leverage),
      size: num(item.volume),
      entryPrice: num(item.avgPrice),
      markPrice: num(item.fairPrice ?? item.tradePrice),
      unrealizedPnl: num(item.unrealisedPNL),
      raw: item,
    })
  }
  return out
}

/** Order/trade history (history-order) + copiers (followers) → history rows.
 *  bingx has no distinct closed-position endpoint (open+close are separate
 *  order rows), so trade records map to `orders` (round-trip PnL/leverage/
 *  avgOpenPrice ride along in raw). Copier labels are already exchange-masked
 *  (se***5@…) and stored for dedupe/aggregation only — the render path emits
 *  aggregates only (spec §6). */
export function parseBingxHistory(
  raw: unknown,
  kind: HistoryKind,
  ctx: ParseCtx
): ParsedHistoryRow[] {
  if (kind === 'copiers') {
    return parseBingxCopiersV1(raw, ctx)
  }

  if (kind === 'orders') {
    const out: ParsedHistoryRow[] = []
    for (const o of recordRows(raw)) {
      const ts = isoTime(o.filledTime) ?? isoTime(o.entrustTime) ?? isoTime(o.updateTime)
      if (ts === null) continue
      const orderKind =
        [o.action, o.orderType].filter((x) => typeof x === 'string' && x).join(' ') || null
      out.push({
        kind: 'orders',
        ts,
        orderKind,
        symbol: typeof o.symbol === 'string' ? o.symbol : null,
        side: orderSide(o.side),
        price: num(o.avgFilledPrice ?? o.entrustPrice),
        qty: num(o.cumFilledVolume ?? o.entrustVolume),
        dedupeHash: dedupeHash('bingx_ord', o.orderId),
        raw: o,
      })
    }
    return out
  }

  if (kind === 'transfers') {
    // trader-open/transfer-detail → fund flows into/out of the copy account.
    // positive=1 → in (deposit), else out.
    const out: ParsedHistoryRow[] = []
    for (const t of recordRows(raw)) {
      const ts = isoTime(t.transactionTime)
      if (ts === null) continue
      out.push({
        kind: 'transfers',
        ts,
        direction: num(t.positive) === 1 ? 'in' : 'out',
        asset: typeof t.marginCoinName === 'string' ? t.marginCoinName : null,
        amount: num(t.assetAmount),
        dedupeHash: dedupeHash('bingx_tr', t.exchangeOrderNo, t.transactionTime),
        raw: t,
      })
    }
    return out
  }

  // position_history not exposed by bingx's detail surfaces (open+close are
  // separate order rows → orders).
  return []
}
