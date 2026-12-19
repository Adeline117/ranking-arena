/**
 * The trader header follows the selected period (P2-11, 2026-11-12 audit).
 *
 * 90D keeps the existing headline (90D board, falling back to the window the
 * serving headline was really taken from). 7D / 30D take score, ROI, trades
 * and rank from that period only and never borrow a 90D value: a missing
 * value stays unknown. `headlineWindow` names the window so labels and the
 * cross-exchange percentile badge never pair a 7D rank with a 90D total.
 */
import type { ExtendedPerformance } from '@/lib/data/trader-view-contracts'
import type { Money, TraderFirstScreen } from '@/lib/data/serving/types'
import type { TraderHeaderAccountMetrics } from '@/app/components/trader/linked-account-view'
import type { HeadlineWindow } from '@/lib/data/serving/headline-window'
import { parseWinRateBasis, type WinRateBasis } from '@/lib/utils/win-rate-basis'
import { publishedRoiBasis, type RoiBasis } from '@/lib/utils/roi-basis'
import { publishedPnlCurrency } from '@/lib/utils/pnl-currency'
import {
  applyServingScoresToPerformance,
  type ServingScoreRowLike,
} from '@/lib/data/serving/legacy-adapter'
import { resolveHeaderDataTime } from '@/app/components/trader/header-data-time'
import { exchangeMddFromExtras, type ExchangeMdd } from '@/app/components/ui/ExchangeMddQualifier'

export type HeaderPeriod = '7D' | '30D' | '90D'

/**
 * 90D-labelled values from a performance record (P1-3, 2026-11-12 audit).
 * Only the 90D period counts: the unsuffixed `arena_score`, `pnl`, `win_rate`
 * and `max_drawdown` and `roi_30d` / `roi_7d` belong to the primary (possibly
 * 30D/7D) period, so a trader without a 90D row shows "—" under the 90D label
 * instead of a shorter window's value.
 */
export function ninetyDayHeadline(
  perf:
    | {
        has_period_90d?: boolean
        arena_score_90d?: number | null
        roi_90d?: number | null
        pnl?: number | null
        pnl_currency?: unknown
        win_rate?: number | null
        max_drawdown?: number | null
      }
    | null
    | undefined
): {
  arena_score: number | null
  roi: number | null
  pnl: number | null
  /** #802/#847: verified settlement currency of `pnl`; travels only with it. */
  pnl_currency: string | null
  win_rate: number | null
  max_drawdown: number | null
} {
  const has90 = perf?.has_period_90d !== false
  const pnl = has90 ? (perf?.pnl ?? null) : null
  return {
    arena_score: perf?.arena_score_90d ?? null,
    roi: perf?.roi_90d ?? null,
    pnl,
    pnl_currency: publishedPnlCurrency(pnl, perf?.pnl_currency),
    win_rate: has90 ? (perf?.win_rate ?? null) : null,
    max_drawdown: has90 ? (perf?.max_drawdown ?? null) : null,
  }
}

/**
 * Score fields for the header of a serving account (#799).
 *
 * A serving profile has no legacy performance payload: its scores come only
 * from the published ranking rows (`servingScores`, the same rows the board and
 * the server summary read). Without this the header and the first-screen
 * "Arena Score" card showed "—" for every serving trader while the board row
 * had a score. Each row lands on its own period's fields only (no 90D value
 * under a 7D/30D label); an idle period's row carries null scores and is
 * additionally withheld by the caller's idle-window state.
 */
export function servingHeaderPerformance(
  scores: readonly ServingScoreRowLike[] | null | undefined
): ExtendedPerformance | null {
  if (!scores || scores.length === 0) return null
  return applyServingScoresToPerformance({}, [...scores])
}

type HeadlineMetrics = Pick<
  TraderHeaderAccountMetrics,
  'roi90d' | 'headlineWindow' | 'arenaScore' | 'scoreConfidence' | 'tradesCount'
>

/**
 * The header headline before a 7D/30D selection is applied. A serving headline
 * taken from a non-90D board keeps its own window and every value comes from
 * that window; otherwise (90D label) only 90D values are used. `visible` values
 * already obey that contract (absent window = 90D, see `ninetyDayHeadline`).
 */
export function resolveHeadline(input: {
  performance: ExtendedPerformance | null
  headlineWindow: HeadlineWindow | undefined
  visible: { roi?: number | null; arena_score?: number | null }
  accountDetailReady: boolean
}): HeadlineMetrics {
  const perf = input.performance
  const window = input.headlineWindow
  if (window === '7d' || window === '30d') {
    const is7 = window === '7d'
    return {
      roi90d: input.visible.roi ?? undefined,
      headlineWindow: window,
      arenaScore: (is7 ? perf?.arena_score_7d : perf?.arena_score_30d) ?? null,
      scoreConfidence: (is7 ? perf?.score_confidence_7d : perf?.score_confidence_30d) ?? null,
      tradesCount: (is7 ? perf?.trades_count_7d : perf?.trades_count_30d) ?? null,
    }
  }
  const ninety = ninetyDayHeadline(perf)
  const visible = input.accountDetailReady ? input.visible : {}
  return {
    roi90d: ninety.roi ?? visible.roi ?? undefined,
    headlineWindow: window,
    arenaScore: ninety.arena_score ?? visible.arena_score ?? null,
    scoreConfidence: perf?.score_confidence ?? null,
    // Unsuffixed trades_count is the primary period: not 90D without a 90D row.
    tradesCount: perf?.has_period_90d === false ? null : (perf?.trades_count ?? null),
  }
}

export function applyHeaderPeriod(
  period: HeaderPeriod,
  base: TraderHeaderAccountMetrics,
  input: {
    performance: ExtendedPerformance | null
    entries: TraderFirstScreen['entries'] | null | undefined
    accountDetailReady: boolean
  }
): TraderHeaderAccountMetrics {
  if (period === '90D') return base
  const perf = input.performance
  const days = period === '7D' ? 7 : 30
  const entry = input.accountDetailReady
    ? input.entries?.find((candidate) => candidate.timeframe === days)
    : undefined
  const roi = entry?.headlineRoi ?? (period === '7D' ? perf?.roi_7d : perf?.roi_30d)
  return {
    ...base,
    roi90d: roi ?? undefined,
    headlineWindow: `${days}d`,
    arenaScore: (period === '7D' ? perf?.arena_score_7d : perf?.arena_score_30d) ?? null,
    scoreConfidence:
      (period === '7D' ? perf?.score_confidence_7d : perf?.score_confidence_30d) ?? null,
    tradesCount: (period === '7D' ? perf?.trades_count_7d : perf?.trades_count_30d) ?? null,
    rank: entry?.rank ?? null,
    rankBoard: entry?.rankBoard ?? null,
    // The figures above are this period's entry, so the data time is that
    // entry's capture too (#1052). A serving account with no entry for this
    // period has no figures and no time: another board's capture never dates
    // it. Only an account without first-screen entries keeps its own
    // account-level source time.
    lastUpdated: entry
      ? resolveHeaderDataTime(null, entry.provenance?.asOf)
      : input.accountDetailReady && input.entries?.length
        ? undefined
        : base.lastUpdated,
  }
}

/**
 * PnL / win rate / drawdown for the first-screen metric cards (#694), taken
 * from the same window as the header's score and ROI:
 * - 90D: the visible headline record (`visible` already obeys the 90D-or-own-
 *   headline-window contract, see `ninetyDayHeadline`/`resolveHeadline`).
 * - 7D / 30D: that period's suffixed performance fields only; a missing value
 *   stays null (shown as "—"), never a 90D value under a 7D label.
 */
export function headerSupportingMetrics(
  period: HeaderPeriod,
  input: {
    visible: {
      pnl?: number | null
      win_rate?: number | null
      max_drawdown?: number | null
    }
    performance: {
      pnl_7d?: number | null
      pnl_30d?: number | null
      win_rate_7d?: number | null
      win_rate_30d?: number | null
      max_drawdown_7d?: number | null
      max_drawdown_30d?: number | null
    } | null
    accountDetailReady: boolean
  }
): { pnl: number | null; winRate: number | null; maxDrawdown: number | null } {
  if (!input.accountDetailReady) return { pnl: null, winRate: null, maxDrawdown: null }
  if (period === '90D') {
    return {
      pnl: input.visible.pnl ?? null,
      winRate: input.visible.win_rate ?? null,
      maxDrawdown: input.visible.max_drawdown ?? null,
    }
  }
  const perf = input.performance
  const is7 = period === '7D'
  return {
    pnl: (is7 ? perf?.pnl_7d : perf?.pnl_30d) ?? null,
    winRate: (is7 ? perf?.win_rate_7d : perf?.win_rate_30d) ?? null,
    maxDrawdown: (is7 ? perf?.max_drawdown_7d : perf?.max_drawdown_30d) ?? null,
  }
}

/**
 * #847: the PnL card of a non-serving (legacy) account. 90D is the published
 * ranking row, so it keeps that row's verified settlement currency — the same
 * value and unit the server summary shows. 7D / 30D come from period stats
 * that carry no verified unit: the amount stays withheld ("—"), never "$".
 */
export function headerLegacyPnl(
  period: HeaderPeriod,
  input: {
    visible: { pnl_currency?: string | null }
    supportingPnl: number | null
    /** The account's performance record; `has_period_90d: false` = no 90D row. */
    performance?: { has_period_90d?: boolean } | null
  }
): { pnl: number | null; currency: string | null } {
  if (period !== '90D') return { pnl: input.supportingPnl, currency: null }
  // The reader falls back 90D → 30D → 7D, so without a 90D row the headline
  // PnL belongs to a shorter period: never show it (or its unit) as 90D.
  if (input.performance?.has_period_90d === false) return { pnl: null, currency: null }
  return {
    pnl: input.supportingPnl,
    currency: publishedPnlCurrency(input.supportingPnl, input.visible.pnl_currency),
  }
}

/**
 * #802: the PnL card of a serving account is the PUBLISHED PnL of the period on
 * screen with its verified settlement currency, or nothing. 90D follows the
 * headline (same window as the header ROI); 7D / 30D take that period's public
 * row only. A trader_stats PnL has no verified unit and is never shown here.
 */
export function headerPublishedPnl(
  period: HeaderPeriod,
  input: {
    visible: { pnl?: number | null; pnl_currency?: string | null }
    entries: TraderFirstScreen['entries'] | undefined
    accountDetailReady: boolean
  }
): { pnl: number | null; currency: string | null } {
  if (!input.accountDetailReady) return { pnl: null, currency: null }
  if (period === '90D') {
    const pnl = input.visible.pnl ?? null
    return { pnl, currency: pnl === null ? null : (input.visible.pnl_currency ?? null) }
  }
  const timeframe = period === '7D' ? 7 : 30
  const money: Money | null =
    input.entries?.find((entry) => entry.timeframe === timeframe)?.headlinePnl ?? null
  return { pnl: money?.value ?? null, currency: money?.currency ?? null }
}

/**
 * Basis of the win rate on the first-screen win-rate card (#630, #825). The
 * server summary labelled a non-per-trade win rate (OKX: share of profitable
 * days); once it gives way to the metric cards after hydration, the card has
 * to carry the same label. The basis belongs to the window the card's win
 * rate is taken from: the headline window under the 90D selection (see
 * `headerSupportingMetrics`), otherwise the selected period. Read from the
 * published score rows first, then the first-screen entry of that window.
 * Absent or unknown = per trade (null).
 */
export function headerWinRateBasis(
  period: HeaderPeriod,
  input: {
    headlineWindow: HeadlineWindow | undefined
    performance: Pick<ExtendedPerformance, 'winRateBases'> | null
    entries: TraderFirstScreen['entries'] | null | undefined
    accountDetailReady: boolean
  }
): WinRateBasis | null {
  if (!input.accountDetailReady) return null
  const season: HeaderPeriod =
    period !== '90D'
      ? period
      : input.headlineWindow === '7d'
        ? '7D'
        : input.headlineWindow === '30d'
          ? '30D'
          : '90D'
  const timeframe = season === '7D' ? 7 : season === '30D' ? 30 : 90
  return (
    parseWinRateBasis(input.performance?.winRateBases?.[season]) ??
    parseWinRateBasis(
      input.entries?.find((entry) => entry.timeframe === timeframe)?.extras.win_rate_basis
    )
  )
}

/**
 * #1033: the basis of the header ROI when Arena computed it (gtrade). Read
 * only from the first-screen entry of the window the header ROI is taken
 * from, whose extras carry the PUBLISHED basis (first-screen.ts strips the
 * observation's own). Absent or unknown = the exchange's own ROI (null).
 */
export function headerRoiBasis(
  period: HeaderPeriod,
  input: {
    headlineWindow: HeadlineWindow | undefined
    entries: TraderFirstScreen['entries'] | null | undefined
  }
): RoiBasis | null {
  const season: HeaderPeriod =
    period !== '90D'
      ? period
      : input.headlineWindow === '7d'
        ? '7D'
        : input.headlineWindow === '30d'
          ? '30D'
          : '90D'
  const timeframe = season === '7D' ? 7 : season === '30D' ? 30 : 90
  const entry = input.entries?.find((candidate) => candidate.timeframe === timeframe)
  return entry ? publishedRoiBasis(entry.headlineRoi, entry.extras.roi_basis) : null
}

/**
 * #1624 / #1658: the exchange's own drawdown (HTX `exchange_mdd_roi_points`
 * above 100%, Phemex `exchange_mdd_capped` at 100%) for the drawdown card, from the first-screen entry of the window that card's
 * drawdown is taken from (the headline window under 90D, otherwise the
 * selected period; see `headerSupportingMetrics`). first-screen.ts keeps the
 * value only on an entry without a published drawdown. Null otherwise and
 * before the account detail is ready.
 */
export function headerExchangeMdd(
  period: HeaderPeriod,
  input: {
    headlineWindow: HeadlineWindow | undefined
    entries: TraderFirstScreen['entries'] | null | undefined
    accountDetailReady: boolean
  }
): ExchangeMdd | null {
  if (!input.accountDetailReady) return null
  const timeframe =
    period === '7D'
      ? 7
      : period === '30D'
        ? 30
        : input.headlineWindow === '7d'
          ? 7
          : input.headlineWindow === '30d'
            ? 30
            : 90
  const entry = input.entries?.find((candidate) => candidate.timeframe === timeframe)
  return exchangeMddFromExtras(entry?.extras)
}
