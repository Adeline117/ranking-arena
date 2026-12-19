/**
 * Tier-A first screen (spec §2.4-1): the arena RPC supplies identity and
 * board-display observations. Public rank/ROI/PnL are overlaid only from the
 * current sealed public cohort; the raw RPC must never become rank authority.
 */

import { publishedRoiBasis } from '@/lib/utils/roi-basis'
import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'
import { logRpcError } from './log-rpc-error'
import { getTraderAvatarSrc } from '@/lib/utils/avatar'
import {
  EXCHANGE_MDD_CAPPED_KEY,
  EXCHANGE_MDD_ROI_POINTS_KEY,
  projectBoardExtras,
} from './board-extras'
import {
  fetchPublicProfileRankingRows,
  PUBLIC_PROFILE_RANKING_PERIODS,
  type PublicProfileRankingResult,
} from '@/lib/data/trader/public-profile-ranking'
import { fetchRankedPortfolioCounts, RANKED_PORTFOLIO_COUNT_KEY } from './ranked-portfolio'
import { fetchProfileStyleLabels } from './profile-style-labels'
import type { Money, SourceCapability, TraderFirstScreen } from './types'
import type { ServingResolved } from './resolve'
import { getCachedSourceCapabilitiesWithin } from './cached-capabilities'
import { publishedPnlCurrency } from '@/lib/utils/pnl-currency'
import { rowDataAsOfIso } from '@/lib/utils/data-time'

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

interface RpcEntry {
  timeframe: number
  headlineWinRate: number | string | null
  extras: Record<string, unknown> | null
  asOf: string
}

type RankingPeriod = (typeof PUBLIC_PROFILE_RANKING_PERIODS)[number]

function derivedTimeframesOf(
  capability: Pick<SourceCapability, 'timeframes'> | undefined
): ReadonlySet<7 | 30 | 90> {
  const out = new Set<7 | 30 | 90>()
  if (!capability) return out
  for (const tf of [7, 30, 90] as const) {
    if (capability.timeframes[String(tf) as '7' | '30' | '90'] === 'derived') out.add(tf)
  }
  return out
}

function rankingPeriodFor(timeframe: 7 | 30 | 90): RankingPeriod {
  return `${timeframe}D` as RankingPeriod
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * #802: a published PnL as Money, only with a verified settlement currency
 * (USDT/USDC/USDx/USD) next to a finite value; otherwise null (unknown).
 */
export function publishedPnlMoney(pnl: unknown, currency: unknown): Money | null {
  const value = finiteOrNull(pnl)
  const unit = publishedPnlCurrency(value, currency)
  return value !== null && unit !== null ? { value, currency: unit } : null
}

/**
 * Win rate and max drawdown on the first screen are the PUBLISHED ranking
 * values (percent, the numbers the board shows) or nothing.
 *
 * The board extras are the exchange's raw row. Sources disagree on the unit —
 * htx / gate / blofin / xt / bitunix send fractions (0.66), bitget / binance /
 * btcc / lbank send percents (66) — and every consumer reads `extras.mdd` and
 * `headlineWinRate ?? extras.win_rate` through one percent formatter, so the
 * fractional sources rendered 100x too small (in server HTML and JSON-LD too).
 * Replacing them here fixes every consumer at once and removes the raw values,
 * so nothing can fall back to them: not published means not shown.
 */
function withPublishedRiskMetrics(
  entry: TraderFirstScreen['entries'][number],
  published: {
    winRate: number | null
    maxDrawdown: number | null
    /** #630: the published basis of winRate (public_ranked_leaderboard.win_rate_basis). */
    winRateBasis?: string | null
    /** #1033: the published basis of an Arena-computed ROI, only with a published ROI. */
    roiBasis?: string | null
  }
): TraderFirstScreen['entries'][number] {
  // The raw board's basis goes with its raw win rate: only the published one
  // may label the published value.
  const {
    win_rate: _rawWinRate,
    mdd: _rawMdd,
    win_rate_basis: _rawWinRateBasis,
    // #1033: the observation's own ROI labels describe an unpublished value.
    roi_basis: _rawRoiBasis,
    roi_source: _rawRoiSource,
    // #1611: HTX's own >100% drawdown only stands in for a missing published one.
    [EXCHANGE_MDD_ROI_POINTS_KEY]: exchangeMddRoiPoints,
    // #1658: Phemex's own 100% (capped) drawdown, the same way.
    [EXCHANGE_MDD_CAPPED_KEY]: exchangeMddCapped,
    ...extras
  } = entry.extras
  const winRateBasis =
    published.winRate !== null && typeof published.winRateBasis === 'string'
      ? published.winRateBasis
      : null
  return {
    ...entry,
    headlineWinRate: published.winRate,
    extras: {
      ...extras,
      ...(published.winRate !== null ? { win_rate: published.winRate } : {}),
      ...(winRateBasis !== null ? { win_rate_basis: winRateBasis } : {}),
      ...(typeof published.roiBasis === 'string' ? { roi_basis: published.roiBasis } : {}),
      ...(published.maxDrawdown !== null ? { mdd: published.maxDrawdown } : {}),
      ...(published.maxDrawdown === null && exchangeMddRoiPoints !== undefined
        ? { [EXCHANGE_MDD_ROI_POINTS_KEY]: exchangeMddRoiPoints }
        : {}),
      ...(published.maxDrawdown === null && exchangeMddCapped !== undefined
        ? { [EXCHANGE_MDD_CAPPED_KEY]: exchangeMddCapped }
        : {}),
    },
  }
}

function unknownRankingEntry(
  entry: TraderFirstScreen['entries'][number],
  visibility: TraderFirstScreen['entries'][number]['rankingVisibility'],
  reason: string | null
): TraderFirstScreen['entries'][number] {
  return {
    ...withPublishedRiskMetrics(entry, { winRate: null, maxDrawdown: null }),
    rank: null,
    rankingVisibility: visibility,
    rankingVisibilityReason: reason,
    headlineRoi: null,
    // Without a public cohort row there is no verified settlement currency;
    // a raw board currency cannot certify a public ranking PnL value.
    headlinePnl: null,
  }
}

/**
 * Apply the narrow, already-sanitized public ranking projection to an arena
 * first-screen observation. Missing/malformed/currently-withdrawn cohort rows
 * fail closed per timeframe: identity/extras can remain visible, but rank,
 * ROI, PnL, win rate and max drawdown cannot leak from the board RPC.
 */
export function overlayPublicFirstScreenRanking(
  firstScreen: TraderFirstScreen,
  cohort: PublicProfileRankingResult,
  /**
   * Timeframes whose figures this source assembles from account detail pages
   * (capability matrix). Only these are dated by the row's own data time
   * (#1373); a native board's ROI/PnL keep the board capture time.
   */
  derivedTimeframes: ReadonlySet<7 | 30 | 90> = new Set()
): TraderFirstScreen {
  const rowsByPeriod = new Map(cohort.rows.map((row) => [row.season_id, row]))

  return {
    ...firstScreen,
    entries: firstScreen.entries.map((entry) => {
      const row = rowsByPeriod.get(rankingPeriodFor(entry.timeframe))
      if (!row) {
        return unknownRankingEntry(
          entry,
          cohort.rankingVisibility,
          cohort.rankingVisibilityReason ?? 'public_rank_unavailable'
        )
      }

      const roi = finiteOrNull(row.roi)
      if (!Number.isSafeInteger(row.rank) || row.rank <= 0 || roi === null) {
        return unknownRankingEntry(entry, 'unknown', 'public_cohort_unverified')
      }
      // #1199/#1373: data_as_of is the OLDEST of the row's public values. On a
      // native board a profile-captured risk metric drags it behind the board
      // capture that dated ROI/PnL, so only a derived period uses it.
      // NULL/unusable keeps the board observation's capture time.
      const isDerived = derivedTimeframes.has(entry.timeframe)
      const rowDataAsOf = isDerived ? rowDataAsOfIso(row.data_as_of) : null
      // #1460: on a native period it rides along without replacing the time.
      const oldestValueAsOf = isDerived ? null : rowDataAsOfIso(row.data_as_of)

      return {
        ...withPublishedRiskMetrics(entry, {
          winRate: finiteOrNull(row.win_rate),
          maxDrawdown: finiteOrNull(row.max_drawdown),
          winRateBasis: typeof row.win_rate_basis === 'string' ? row.win_rate_basis : null,
          // roi is a finite published value here (checked above).
          roiBasis: publishedRoiBasis(roi, row.roi_basis),
        }),
        rank: row.rank,
        rankBoard: typeof row.rank_board === 'string' ? row.rank_board : null,
        rankingVisibility: 'verified',
        rankingVisibilityReason: null,
        provenance:
          rowDataAsOf !== null
            ? { ...entry.provenance, asOf: rowDataAsOf }
            : oldestValueAsOf !== null
              ? { ...entry.provenance, oldestValueAsOf }
              : entry.provenance,
        headlineRoi: roi,
        // #802: the published PnL only with the settlement currency the scoring
        // worker verified for it (public_ranked_leaderboard.pnl_currency).
        // Without one it stays unknown; a raw RPC currency never labels it.
        headlinePnl: publishedPnlMoney(row.pnl, row.pnl_currency),
        arenaFollowers:
          Number.isSafeInteger(row.followers) && (row.followers as number) >= 0
            ? (row.followers as number)
            : null,
      }
    }),
  }
}

/**
 * Attach "this trader has N portfolios, the best-ranked one is shown" (#584) to
 * the timeframes that publish a rank. A timeframe without a verified rank shows
 * no row to explain, so it carries no count.
 */
export function withRankedPortfolioCounts(
  firstScreen: TraderFirstScreen,
  counts: ReadonlyMap<7 | 30 | 90, number>
): TraderFirstScreen {
  if (counts.size === 0) return firstScreen
  return {
    ...firstScreen,
    entries: firstScreen.entries.map((entry) => {
      const count = counts.get(entry.timeframe)
      if (count === undefined || entry.rankingVisibility !== 'verified' || entry.rank === null) {
        return entry
      }
      return { ...entry, extras: { ...entry.extras, [RANKED_PORTFOLIO_COUNT_KEY]: count } }
    }),
  }
}

async function getArenaFirstScreen(
  supabase: SupabaseClient,
  source: string,
  exchangeTraderId: string
): Promise<TraderFirstScreen | null> {
  const { data, error } = await supabase.rpc('arena_first_screen', {
    p_source: source,
    p_trader: exchangeTraderId,
  })
  logRpcError('arena_first_screen', error)
  // A failed read is not "this trader has no first screen": callers must be
  // able to say the data could not be loaded instead of rendering blanks.
  if (error) throw new Error(`arena_first_screen failed: ${error.message}`)
  if (!data) return null
  const d = data as Record<string, unknown>
  if (typeof d.source !== 'string' || typeof d.exchangeTraderId !== 'string') return null

  const rawEntries = Array.isArray(d.entries) ? (d.entries as RpcEntry[]) : []
  const avatarMirrorUrl = typeof d.avatarMirrorUrl === 'string' ? d.avatarMirrorUrl : null
  const avatarOriginUrl = typeof d.avatarOriginUrl === 'string' ? d.avatarOriginUrl : null

  return {
    source: d.source,
    exchangeTraderId: d.exchangeTraderId,
    nickname: typeof d.nickname === 'string' ? d.nickname : null,
    avatarMirrorUrl,
    avatarOriginUrl,
    avatarSrc: getTraderAvatarSrc({ avatarMirrorUrl, avatarOriginUrl }),
    walletAddress: typeof d.walletAddress === 'string' ? d.walletAddress : null,
    traderKind: d.traderKind === 'bot' ? 'bot' : 'human',
    botStrategy:
      d.botStrategy === 'martingale' || d.botStrategy === 'grid' || d.botStrategy === 'ai'
        ? d.botStrategy
        : null,
    entries: rawEntries
      .filter((e) => e.timeframe === 7 || e.timeframe === 30 || e.timeframe === 90)
      .map((e) => {
        return {
          timeframe: e.timeframe as 7 | 30 | 90,
          rank: null,
          rankingVisibility: 'unknown' as const,
          rankingVisibilityReason: 'public_cohort_unavailable',
          headlineRoi: null,
          headlinePnl: null,
          headlineWinRate: numOrNull(e.headlineWinRate),
          extras: projectBoardExtras(d.source as string, e.extras, e.timeframe),
          provenance: { source: d.source as string, asOf: e.asOf },
        }
      }),
  }
}

/**
 * Public Tier-A reader. It intentionally bypasses cross-request rank caches:
 * a source being withdrawn from the sealed cohort must remove its header rank
 * on the next render rather than replay a previously valid board observation.
 */
export async function getPublicFirstScreen(
  supabase: SupabaseClient,
  source: string,
  exchangeTraderId: string,
  /**
   * The same account's source as the public ranking names it. Some sources are
   * published under an alias (public `blofin`, serving slug `blofin_futures`);
   * reading the cohort by the slug finds no rank at all. Defaults to `source`.
   */
  publicSource: string = source
): Promise<TraderFirstScreen | null> {
  const [firstScreen, cohort, portfolioCounts, profileStyleLabels, capabilities] =
    await Promise.all([
      getArenaFirstScreen(supabase, source, exchangeTraderId),
      fetchPublicProfileRankingRows(supabase, {
        source: publicSource,
        sourceTraderId: exchangeTraderId,
        periods: PUBLIC_PROFILE_RANKING_PERIODS,
      }),
      // Best effort: the disclosure note must never cost the first screen.
      fetchRankedPortfolioCounts(supabase, source, exchangeTraderId).catch((err: unknown) => {
        logger.warn(
          '[first-screen] ranked portfolio count read failed:',
          err instanceof Error ? err.message : String(err)
        )
        return new Map<7 | 30 | 90, number>()
      }),
      // Best effort (#1621): Bitget/HTX style labels live on the profile row.
      fetchProfileStyleLabels(supabase, source, exchangeTraderId).catch((err: unknown) => {
        logger.warn(
          '[first-screen] profile style labels read failed:',
          err instanceof Error ? err.message : String(err)
        )
        return [] as string[]
      }),
      // Best effort (#1373): unknown capabilities date every period by its board
      // capture, the conservative choice.
      getCachedSourceCapabilitiesWithin(1_000),
    ])

  if (!firstScreen) return null

  // The RPC identity is an observation, not a reason to change the exact
  // public-cohort scope requested by the resolved route identity. A mismatch
  // therefore returns identity/extras only with all ranking fields unknown.
  if (firstScreen.source !== source || firstScreen.exchangeTraderId !== exchangeTraderId) {
    return overlayPublicFirstScreenRanking(firstScreen, {
      rows: [],
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'first_screen_identity_mismatch',
    })
  }

  const ranked = withRankedPortfolioCounts(
    overlayPublicFirstScreenRanking(firstScreen, cohort, derivedTimeframesOf(capabilities[source])),
    portfolioCounts
  )
  return profileStyleLabels.length > 0 ? { ...ranked, profileStyleLabels } : ranked
}

/**
 * Backward-compatible name for existing serving callers. It is deliberately
 * the same sealed-cohort reader, never the raw arena_first_screen mapper.
 */
export const getFirstScreen = getPublicFirstScreen

/**
 * The first screen of a resolved serving trader whose own first-screen read
 * returned nothing. entries=[] keeps the client in serving mode (never the
 * legacy 404 path). `readFailed` marks a read that errored or timed out, which
 * the page discloses instead of presenting the blanks as "no data".
 */
export function synthesizeFirstScreen(
  resolved: Pick<
    ServingResolved,
    'source' | 'exchangeTraderId' | 'nickname' | 'avatarMirrorUrl' | 'avatarOriginUrl'
  >,
  options: { readFailed: boolean }
): TraderFirstScreen {
  return {
    source: resolved.source,
    exchangeTraderId: resolved.exchangeTraderId,
    nickname: resolved.nickname,
    avatarMirrorUrl: resolved.avatarMirrorUrl,
    avatarOriginUrl: resolved.avatarOriginUrl,
    avatarSrc: getTraderAvatarSrc({
      avatarMirrorUrl: resolved.avatarMirrorUrl,
      avatarOriginUrl: resolved.avatarOriginUrl,
    }),
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    entries: [],
    ...(options.readFailed ? { readFailed: true } : {}),
  }
}
