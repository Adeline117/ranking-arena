/**
 * The one reader behind a shared rank card: the `/share/rank/[trader_key]`
 * page and the `/api/og/rank` image.
 *
 * A rank card is a claim made under the arenafi.org name, so every figure on
 * it comes from the trader's own row in the sealed public leaderboard for the
 * requested window. Nothing a caller writes into a URL is drawn: a request
 * names a trader and a window, and this reader answers with the published row
 * or with "not on this board".
 *
 * Three outcomes, never collapsed into each other:
 *  - `found`       the identity resolved and it has a published row in the window
 *  - `not_found`   no such trader, an ambiguous handle, or not on this board
 *  - `unavailable` a lookup failed or timed out: there is no answer, which is
 *                  NOT "no such trader" (callers answer 5xx, never a 404)
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import { publicLookupRows } from '@/lib/rankings/public-cohort'
import { rankBoardOfRow, type RankBoard } from '@/lib/rankings/rank-board'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('share-rank')

export type ShareRankWindow = '7D' | '30D' | '90D'

/**
 * A link without `window` reads the site-wide default period (90D, as the
 * homepage, search, badges and exchange pages). The site's own share buttons
 * always name the window; only hand-typed or old links land here (ledger R-13).
 */
export const DEFAULT_SHARE_RANK_WINDOW: ShareRankWindow = '90D'

const SHARE_RANK_WINDOWS: Record<string, ShareRankWindow> = {
  '7d': '7D',
  '30d': '30D',
  '90d': '90D',
  '7D': '7D',
  '30D': '30D',
  '90D': '90D',
}

/** A missing window is the default; a window that is not 7D/30D/90D is `null`. */
export function parseShareRankWindow(raw: string | null | undefined): ShareRankWindow | null {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_SHARE_RANK_WINDOW
  return SHARE_RANK_WINDOWS[raw] ?? null
}

// A sealed row membership proof is available through this view, while a
// global count receipt scoped to the same seal is not. Keep that distinction
// explicit: share cards may show a verified rank but must leave total and
// percentile unknown instead of reading raw MAX(rank) or a count cache.
export const PUBLIC_SHARE_RANK_COLUMNS =
  'rank,rank_change,roi,pnl,pnl_currency,win_rate,arena_score,max_drawdown,source,source_trader_id,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,idle_window,rank_board'

// During cron contention, identity resolution and the view read can block on
// row locks for 30+ seconds. Race against this timeout so the request fails
// fast; a timed-out or failed lookup is "unavailable", never a 404.
const LOOKUP_TIMEOUT_MS = 3000

export interface PublishedShareRank {
  /** The source as the public ranking names it. */
  source: string
  sourceTraderId: string
  /** Published nickname, or the trader id when the account has none. */
  name: string
  window: ShareRankWindow
  /** Null for an idle-window row: ranked, but no trading and no score. */
  rank: number | null
  /** Movement vs the previous ranking computation (+ = climbed). */
  rankChange: number | null
  roi: number | null
  pnl: number | null
  /** Settlement currency of `pnl` as published; a card draws PnL only with one. */
  pnlCurrency: string | null
  winRate: number | null
  score: number | null
  maxDrawdown: number | null
  /** Ranked in this window but no trading: the card says so instead of a score. */
  idle: boolean
  /** Rank board of rank/score (#728): a USDx rank is on the USDx board only. */
  rankBoard: RankBoard
}

export type PublishedShareRankResult =
  | { status: 'found'; card: PublishedShareRank }
  | { status: 'not_found' }
  | { status: 'unavailable' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function positiveRankOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

type ShareRankFigures = Omit<PublishedShareRank, 'source' | 'sourceTraderId' | 'name' | 'window'>

function verifiedShareRank(
  candidate: unknown,
  source: string,
  sourceTraderId: string,
  seasonId: ShareRankWindow
): ShareRankFigures | null {
  // A public view row is still rechecked locally so a stale cache/proxy or a
  // malformed row cannot become a public rank, metric, or OG-card claim.
  const sanitized = sanitizePublicRankingPayload(
    { traders: candidate === null || candidate === undefined ? [] : [candidate], period: seasonId },
    { expectedPeriod: seasonId }
  ) as { traders?: unknown[] }
  const row = sanitized.traders?.[0]
  if (!isRecord(row) || row.source !== source || row.source_trader_id !== sourceTraderId) {
    return null
  }

  const rank = positiveRankOrNull(row.rank)
  if (rank === null) return null

  // An idle-window row (no ROI and no PnL in the period) is published but not
  // scored. A card shows "no trading this period" for it, not a rank, a return
  // or a placeholder score. Its own win rate / drawdown stay if it has them.
  if (row.idle_window === true) {
    return {
      rank: null,
      rankChange: null,
      roi: null,
      pnl: null,
      pnlCurrency: null,
      winRate: finiteOrNull(row.win_rate),
      score: null,
      maxDrawdown: finiteOrNull(row.max_drawdown),
      idle: true,
      rankBoard: rankBoardOfRow(row),
    }
  }

  return {
    rank,
    rankChange: finiteOrNull(row.rank_change),
    roi: finiteOrNull(row.roi),
    pnl: finiteOrNull(row.pnl),
    pnlCurrency: typeof row.pnl_currency === 'string' ? row.pnl_currency : null,
    winRate: finiteOrNull(row.win_rate),
    score: finiteOrNull(row.arena_score),
    maxDrawdown: finiteOrNull(row.max_drawdown),
    idle: false,
    rankBoard: rankBoardOfRow(row),
  }
}

const TIMED_OUT = Symbol('share-rank-timeout')

function withTimeout<T>(work: PromiseLike<T>): Promise<T | typeof TIMED_OUT> {
  return Promise.race([
    Promise.resolve(work),
    new Promise<typeof TIMED_OUT>((resolve) =>
      setTimeout(() => resolve(TIMED_OUT), LOOKUP_TIMEOUT_MS)
    ),
  ])
}

/**
 * Read what the public leaderboard publishes about one trader in one window.
 *
 * `traderKey` is the exchange's trader id or the published nickname, matched
 * exactly as stored (ids are case-sensitive per source). `platform` narrows a
 * nickname shared by several accounts; either spelling of a source is accepted
 * by the identity resolver.
 */
export async function readPublishedShareRank(
  supabase: SupabaseClient<Database>,
  params: { traderKey: string; platform?: string; window: ShareRankWindow }
): Promise<PublishedShareRankResult> {
  const { traderKey, window: seasonId } = params
  const platform = params.platform || undefined
  try {
    const resolution = await withTimeout(
      resolveTraderIdentity(supabase, { handle: traderKey, platform })
    )
    if (resolution === TIMED_OUT) {
      logger.warn('[share/rank] identity lookup timed out', { platform: platform ?? null })
      return { status: 'unavailable' }
    }
    // resolveTraderIdentity logs its own failure.
    if (resolution.status === 'error') return { status: 'unavailable' }
    if (resolution.status !== 'found') return { status: 'not_found' }
    const resolved = resolution.identity
    if (!isPublicRankingSourceAllowed(resolved.platform)) return { status: 'not_found' }

    const rankResult = await withTimeout(
      publicLookupRows(
        supabase
          .from('public_ranked_leaderboard')
          .select(PUBLIC_SHARE_RANK_COLUMNS)
          .eq('source', resolved.platform)
          .eq('source_trader_id', resolved.traderKey)
          .eq('season_id', seasonId)
      ).maybeSingle()
    )
    if (rankResult === TIMED_OUT) {
      logger.warn('[share/rank] public ranking lookup timed out', {
        source: resolved.platform,
        seasonId,
      })
      return { status: 'unavailable' }
    }
    if (rankResult.error) {
      // A failed read is not "not on the board": never answer it with a 404,
      // and never let a caller fall back to figures from anywhere else.
      logger.error('[share/rank] public ranking lookup failed:', {
        source: resolved.platform,
        traderKey: resolved.traderKey,
        seasonId,
        error: rankResult.error.message,
      })
      return { status: 'unavailable' }
    }

    const figures = verifiedShareRank(
      rankResult.data,
      resolved.platform,
      resolved.traderKey,
      seasonId
    )
    if (!figures) return { status: 'not_found' }

    return {
      status: 'found',
      card: {
        source: resolved.platform,
        sourceTraderId: resolved.traderKey,
        name: resolved.handle || resolved.traderKey,
        window: seasonId,
        ...figures,
      },
    }
  } catch (error) {
    logger.error(
      '[share/rank] resolve failed:',
      error instanceof Error ? error.message : String(error)
    )
    return { status: 'unavailable' }
  }
}
