/**
 * /share/rank/[trader_key] -- share URL that redirects to the trader detail page
 *
 * Resolves trader_key to its source + source_trader_id and redirects to
 * /trader/<source_trader_id>?platform=<source>. An unresolvable key is a 404.
 *
 * Bot crawlers (X/Twitter) see the OG meta tags in generateMetadata before
 * the redirect happens, so social cards still work even during redirect.
 */

import type { Metadata } from 'next'
import { redirect, notFound } from 'next/navigation'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import { getVerifiedTraderKeys, verifiedTraderKey } from '@/lib/data/verified-traders'
import { createOgVerificationProof } from '@/lib/utils/og-verification-proof'
import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import { BASE_URL } from '@/lib/constants/urls'
import { platformLabel } from '@/lib/constants/platform-labels'
import { createLogger } from '@/lib/utils/logger'
import { DEFAULT_RANK_BOARD, rankBoardOfRow, type RankBoard } from '@/lib/rankings/rank-board'
import { publicLookupRows } from '@/lib/rankings/public-cohort'
import { traderProfilePath } from '@/lib/seo/trader-url'

const logger = createLogger('share-rank')

export const revalidate = 300

// A sealed row membership proof is available through this view, while a
// global count receipt scoped to the same seal is not. Keep that distinction
// explicit: share cards may show a verified rank but must leave total and
// percentile unknown instead of reading raw MAX(rank) or a count cache.
const PUBLIC_SHARE_RANK_COLUMNS =
  'rank,rank_change,roi,pnl,win_rate,arena_score,max_drawdown,source,source_trader_id,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,idle_window,rank_board'

type VerifiedShareRank = {
  /** Null for an idle-window row: ranked, but no trading and no score. */
  rank: number | null
  rankChange: number | null
  roi: number | null
  winRate: number | null
  score: number | null
  maxDrawdown: number | null
  idle: boolean
  /** Rank board of rank/score (#728). */
  rankBoard: RankBoard
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Local bridge until generated Supabase types include the additive public view. */
function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function positiveRankOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function verifiedShareRank(
  candidate: unknown,
  source: string,
  sourceTraderId: string,
  seasonId: string
): VerifiedShareRank | null {
  // A public view row is still rechecked locally so a stale cache/proxy or a
  // malformed row cannot become a public rank, metric, or OG-card claim.
  const sanitized = sanitizePublicRankingPayload(
    { traders: candidate === null ? [] : [candidate], period: seasonId },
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
    winRate: finiteOrNull(row.win_rate),
    score: finiteOrNull(row.arena_score),
    maxDrawdown: finiteOrNull(row.max_drawdown),
    idle: false,
    rankBoard: rankBoardOfRow(row),
  }
}

// SSR timeout: during cron contention, identity resolution can block on row
// locks for 30+ seconds. Race against this timeout so the request fails fast;
// a timed-out or failed lookup is "unavailable", never a 404.
const SSR_TIMEOUT_MS = 3000

interface ShareTraderData {
  handle: string
  displayName: string
  platform: string
  platformLabel: string
  rank: number | null
  /** Movement vs the previous ranking computation (+ = climbed). */
  rankChange: number | null
  /** Active read-only exchange authorization; source of the verified data mark. */
  isVerifiedData: boolean
  /** Short-lived HMAC proof; only consumed by the public OG image route. */
  verifiedDataProof: string | null
  verificationSource: string
  verificationTraderId: string
  /** Unknown: this route has no same-cohort global denominator authority. */
  total: number | null
  roi: number | null
  winRate: number | null
  score: number | null
  maxDrawdown: number | null
  /** Ranked in this window but no trading: the card says so instead of a score. */
  idleWindow?: boolean
  /** Rank board of rank/score (#728): a USDx rank is on the USDx board only. */
  rankBoard?: RankBoard
  window: string
}

function traderDetailPath(data: ShareTraderData): string {
  return traderProfilePath(data.verificationTraderId, data.verificationSource)
}

interface Props {
  params: Promise<{ trader_key: string }>
  searchParams: Promise<{ platform?: string; window?: string }>
}

/**
 * A share link without `window` reads the site-wide default period (90D, as
 * the homepage, search, badges and exchange pages). The site's own share
 * buttons always name the window; only hand-typed or old links land here
 * (ledger R-13).
 */
const DEFAULT_SHARE_WINDOW = '90d'

async function resolveTraderForShare(
  traderKey: string,
  platform?: string,
  windowParam = DEFAULT_SHARE_WINDOW
): Promise<{ data: ShareTraderData | null; unavailable?: true }> {
  try {
    const supabase = getSupabaseAdmin()
    const seasonMap: Record<string, string> = {
      '7d': '7D',
      '30d': '30D',
      '90d': '90D',
      '7D': '7D',
      '30D': '30D',
      '90D': '90D',
    }
    const seasonId = seasonMap[windowParam] ?? '90D'

    // Identity resolution with a timeout — this is the call that hangs during
    // compute-leaderboard cron contention.
    const resolution = await Promise.race([
      resolveTraderIdentity(supabase, { handle: traderKey, platform }),
      new Promise<{ status: 'error' }>((resolve) =>
        setTimeout(() => resolve({ status: 'error' }), SSR_TIMEOUT_MS)
      ),
    ])

    if (resolution.status === 'error') return { data: null, unavailable: true }
    if (resolution.status !== 'found') return { data: null }
    const resolved = resolution.identity

    const effectivePlatform = platform || resolved.platform
    const platLabel = platformLabel(effectivePlatform)

    const rankResult = isPublicRankingSourceAllowed(resolved.platform)
      ? await Promise.race([
          publicLookupRows(
            supabase
              .from('public_ranked_leaderboard')
              .select(PUBLIC_SHARE_RANK_COLUMNS)
              .eq('source', resolved.platform)
              .eq('source_trader_id', resolved.traderKey)
              .eq('season_id', seasonId)
          ).maybeSingle(),
          new Promise<{ data: null; error: null }>((resolve) =>
            setTimeout(() => resolve({ data: null, error: null }), SSR_TIMEOUT_MS)
          ),
        ])
      : { data: null, error: null }
    if (rankResult.error) {
      logger.warn('[share/rank] public ranking lookup failed:', {
        source: resolved.platform,
        traderKey: resolved.traderKey,
        seasonId,
        error: rankResult.error.message,
      })
    }
    const rankData = rankResult.error
      ? null
      : verifiedShareRank(rankResult.data, resolved.platform, resolved.traderKey, seasonId)

    const verifiedKeys = await getVerifiedTraderKeys(supabase)
    const isVerifiedData = verifiedKeys.has(
      verifiedTraderKey(resolved.platform, resolved.traderKey)
    )
    const data: ShareTraderData = {
      handle: resolved.handle || traderKey,
      displayName: resolved.handle || traderKey,
      platform: effectivePlatform,
      platformLabel: platLabel,
      rank: rankData?.rank ?? null,
      rankChange: rankData?.rankChange ?? null,
      isVerifiedData,
      verifiedDataProof: isVerifiedData
        ? await createOgVerificationProof(resolved.platform, resolved.traderKey)
        : null,
      verificationSource: resolved.platform,
      verificationTraderId: resolved.traderKey,
      // No same-seal count authority is available on this path. Do not
      // construct a denominator from raw ranks or a cache.
      total: null,
      roi: rankData?.roi ?? null,
      winRate: rankData?.winRate ?? null,
      score: rankData?.score ?? null,
      maxDrawdown: rankData?.maxDrawdown ?? null,
      idleWindow: rankData?.idle === true,
      rankBoard: rankData?.rankBoard ?? DEFAULT_RANK_BOARD,
      window: seasonId,
    }

    return { data }
  } catch (error) {
    logger.warn(
      '[share/rank] resolve failed:',
      error instanceof Error ? error.message : String(error)
    )
    return { data: null, unavailable: true }
  }
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { trader_key } = await params
  if (trader_key.length > 300) return { title: 'Not Found' }
  const { platform, window: windowParam = DEFAULT_SHARE_WINDOW } = await searchParams
  const decoded = decodeURIComponent(trader_key)

  const { data } = await resolveTraderForShare(decoded, platform, windowParam)

  const name = data?.displayName || decoded
  const rank = positiveRankOrNull(data?.rank)
  const total = positiveRankOrNull(data?.total)
  const roi = finiteOrNull(data?.roi)
  const winRate = finiteOrNull(data?.winRate)
  const score = finiteOrNull(data?.score)
  const rankChange = finiteOrNull(data?.rankChange)
  const topPct =
    rank !== null && total !== null && rank <= total ? Math.ceil((rank / total) * 100) : null

  const roiStr = roi != null ? `${roi >= 0 ? '+' : ''}${roi.toFixed(1)}% ROI` : null
  const rankStr = rank != null ? `Ranked ${rank}` : null
  const topStr = topPct != null && topPct <= 25 ? `Top ${topPct}% trader` : null
  const parts = [rankStr, roiStr, topStr].filter(Boolean)

  const title = `${name} Rank Card`
  // `rank`/`Top X%` are GLOBAL cross-exchange positions, so frame them as such —
  // not "on {platform}" (which falsely implied a per-exchange ranking).
  const description = data?.idleWindow
    ? `${name} had no trading in this ranking period on Arena`
    : parts.length
      ? data?.rankBoard === 'usdx'
        ? `${parts.join(' | ')} on the Arena USDx board`
        : `${parts.join(' | ')} across all tracked exchanges on Arena`
      : `${name}'s trading performance card on Arena`

  const ogParams = new URLSearchParams({
    name,
    handle: data?.handle ?? decoded,
    platform: data?.platform ?? platform ?? '',
    window: data?.window ?? windowParam,
  })
  if (rank != null) ogParams.set('rank', String(rank))
  if (data?.rankBoard === 'usdx') ogParams.set('board', 'usdx')
  if (rankChange != null) ogParams.set('rankChange', String(rankChange))
  if (data?.verifiedDataProof) {
    ogParams.set('verification', data.verifiedDataProof)
    ogParams.set('verificationSource', data.verificationSource)
    ogParams.set('verificationTrader', data.verificationTraderId)
  }
  if (total != null) ogParams.set('total', String(total))
  if (roi != null) ogParams.set('roi', String(roi))
  if (winRate != null) ogParams.set('winRate', String(winRate))
  if (score != null) ogParams.set('score', String(score))
  if (data?.idleWindow) ogParams.set('idle', '1')

  const ogImageUrl = `${BASE_URL}/api/og/rank?${ogParams}`
  const pageUrl = data
    ? `${BASE_URL}${traderDetailPath(data)}`
    : `${BASE_URL}/share/rank/${encodeURIComponent(decoded)}`

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: pageUrl,
      siteName: 'Arena',
      type: 'website',
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: `${name} Arena Rank Card` }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImageUrl],
      site: '@arenafi_org',
    },
    alternates: { canonical: pageUrl },
  }
}

export const dynamic = 'force-dynamic'

export default async function ShareRankPage({ params, searchParams }: Props) {
  const { trader_key } = await params
  const { platform, window: windowParam = DEFAULT_SHARE_WINDOW } = await searchParams
  const decoded = decodeURIComponent(trader_key)

  const { data, unavailable } = await resolveTraderForShare(decoded, platform, windowParam)
  // A failed lookup has no answer: surface an error, never a cacheable 404.
  if (unavailable) throw new Error('share/rank: trader lookup unavailable')
  if (!data) notFound()

  redirect(traderDetailPath(data))
}
