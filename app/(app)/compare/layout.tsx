import type { Metadata } from 'next'
import { BASE_URL } from '@/lib/constants/urls'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import { sanitizePublicRankingPayload } from '@/lib/rankings/publication-policy'
import { rankBoardOfRow, type RankBoard } from '@/lib/rankings/rank-board'
import {
  buildCompareUrl,
  parseCompareAccounts,
  type CompareAccountRef,
} from '@/lib/compare/identity'
import { publicLookupRows } from '@/lib/rankings/public-cohort'

const PUBLIC_COMPARE_RANKING_COLUMNS =
  'handle,source,source_trader_id,season_id,rank,roi,arena_score,pnl,win_rate,max_drawdown,score_completeness,metrics_estimated,is_outlier,computed_at,rank_board'

type VerifiedCompareRanking = {
  /** Rank board of the score / PnL (#728). */
  rankBoard: RankBoard
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Narrow bridge while generated Supabase types catch up with the public view. */
function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function positiveRank(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/**
 * The security-barrier view is the cohort authority. Re-check every row at
 * this server boundary as well: a stale cache/proxy payload must never turn
 * into a public OG score or return claim.
 */
function verifyCompareRanking(
  candidate: unknown,
  source: string,
  sourceTraderId: string
): VerifiedCompareRanking | null {
  const sanitized = sanitizePublicRankingPayload(
    { traders: candidate === null ? [] : [candidate], period: '90D' },
    { expectedPeriod: '90D' }
  ) as { traders?: unknown[] }
  const row = sanitized.traders?.[0]
  if (
    !isRecord(row) ||
    row.source !== source ||
    row.source_trader_id !== sourceTraderId ||
    !positiveRank(row.rank) ||
    !finiteNumber(row.roi) ||
    !finiteNumber(row.arena_score) ||
    !finiteNumber(row.pnl)
  ) {
    return null
  }

  return { rankBoard: rankBoardOfRow(row) }
}

/**
 * The og/compare route takes only the accounts and the window, and reads every
 * name and figure it draws from the sealed public ranking itself; this layout
 * sends it no name, return or score. The rows are still checked here so that a
 * comparison the route would refuse (an account that is not on the board, or
 * accounts of different rank boards) unfurls the static site image instead of
 * a broken one. (`/api/compare` can't be used — it's auth-gated, crawlers 401.)
 */
async function buildCompareOgUrl(accounts: CompareAccountRef[]): Promise<string> {
  const staticFallback = `${BASE_URL}/og-image.png`
  if (accounts.length === 0) return staticFallback
  try {
    const supabase = getSupabaseAdmin()
    const rows = await Promise.all(
      accounts.map(async (account) => {
        const resolution = await resolveTraderIdentity(supabase, {
          handle: account.id,
          platform: account.source,
        })
        // Not found, ambiguous, or a failed lookup: no verified card.
        if (resolution.status !== 'found') return null
        const resolved = resolution.identity
        const { data, error } = await publicLookupRows(
          supabase
            .from('public_ranked_leaderboard')
            .select(PUBLIC_COMPARE_RANKING_COLUMNS)
            .eq('source', resolved.platform)
            .eq('source_trader_id', resolved.traderKey)
            .eq('season_id', '90D')
        ).maybeSingle()
        if (error) return null
        return verifyCompareRanking(data, resolved.platform, resolved.traderKey)
      })
    )
    // A partial card would silently change the comparison selected in the
    // shared URL. Without a verified row for every account, publish no rank-
    // derived metric at all.
    if (rows.some((row) => row === null)) return staticFallback

    const verifiedRows = rows as VerifiedCompareRanking[]
    // Scores of two rank boards are percentiles of different cohorts and their
    // PnL is in different units (#728): a card that sets them side by side
    // would compare what cannot be compared. Publish no metric then.
    if (new Set(verifiedRows.map((row) => row.rankBoard)).size > 1) return staticFallback
    const query = buildCompareUrl(accounts).slice('/compare'.length)
    return `${BASE_URL}/api/og/compare${query}&window=90d`
  } catch {
    return staticFallback
  }
}

export async function generateMetadata(props: {
  searchParams?: Promise<{ ids?: string; platforms?: string }>
}): Promise<Metadata> {
  const resolved = props.searchParams ? await props.searchParams : {}
  const ids = resolved.ids
  const platforms = resolved.platforms
  const parsed = parseCompareAccounts(ids, platforms)
  const accounts = parsed.ok ? parsed.accounts : []

  const ogUrl = await buildCompareOgUrl(accounts.slice(0, 3))

  const title = 'Compare Traders'
  const description =
    accounts.length > 0
      ? `Comparing ${accounts.length} traders side-by-side on Arena`
      : 'Compare traders side-by-side across exchanges.'

  return {
    title,
    description,
    alternates: {
      canonical: `${BASE_URL}/compare`,
    },
    openGraph: {
      title,
      description,
      url: `${BASE_URL}${buildCompareUrl(accounts)}`,
      siteName: 'Arena',
      type: 'website',
      images: [{ url: ogUrl, width: 1200, height: 630, alt: 'Arena Trader Comparison' }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogUrl],
      creator: '@arenafi',
    },
  }
}

export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
