import { NULL_DISPLAY, formatROI, formatScoreWhole } from '@/lib/utils/format'
import {
  formatVerifiedPnl,
  publishedPnlCurrency,
  type PnlSettlementCurrency,
} from '@/lib/utils/pnl-currency'
import { cache } from 'react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { createClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { EXCHANGE_CONFIG, resolveExchangeSlug } from '@/lib/constants/exchanges'
import { TOP_EXCHANGE_SLUGS } from '@/lib/constants/exchange-slugs'
import { isRetiredSource } from '@/lib/constants/retired-sources'
import { sourcePopulationScopeKey } from '@/lib/constants/source-scope'
import { tokens } from '@/lib/design-tokens'
import { getAvatarInitial } from '@/lib/utils/avatar'
import { BASE_URL } from '@/lib/constants/urls'
import { readPublishedActiveRankCounts } from '@/lib/rankings/published-source-counts'
import { JsonLd } from '@/app/components/Providers/JsonLd'
import PageHeader from '@/app/components/ui/PageHeader'
import Breadcrumb from '@/app/components/ui/Breadcrumb'
import { formatDisplayName } from '@/app/components/ranking/utils'
import { getServerTranslation } from '@/lib/i18n/server'
import {
  isPublicRankingSourceAllowed,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import {
  generateExchangeCollectionPageSchema,
  generateBreadcrumbSchema,
  type ExchangeSchemaInput,
} from '@/lib/seo/structured-data'
import { rankBoardOfRow, type RankBoard } from '@/lib/rankings/rank-board'
import NotFoundContent from '@/app/components/NotFoundContent'
import { traderCanonicalPath, traderProfilePath } from '@/lib/seo/trader-url'
import { publicCountCohort } from '@/lib/rankings/public-cohort'

// Request-rendered so an in-flight pre-publication ISR render cannot repopulate
// stale ranked traders after the publisher revalidates this path.
export const dynamic = 'force-dynamic'

export function generateStaticParams() {
  return TOP_EXCHANGE_SLUGS.map((slug) => ({ slug }))
}

// Allow non-pre-rendered slugs to render at runtime
export const dynamicParams = true

/**
 * Create a fresh Supabase client for exchange page data fetching.
 * Same pattern as sitemap.ts — avoids stale build-time singletons.
 */
function getExchangeSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  return createClient<Database>(url || '', key || '', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal ?? AbortSignal.timeout(10_000)
        return globalThis.fetch(input, { ...init, signal })
      },
    },
  })
}

interface ExchangeData {
  displayName: string
  sourceKey: string
  sourceType: string
  /**
   * Exact only when the public cohort count query succeeds. `null` is an
   * explicit unknown, never a visible-page lower bound or an estimated count.
   */
  traderCount: number | null
  /**
   * True only when "no top traders" is a confirmed answer (#1388): the source
   * is outside the public ranking contract, or the top query succeeded and
   * passed its public proof. A failed or unverified read is never "confirmed
   * empty", so it never takes the page out of the index.
   */
  boardConfirmed: boolean
  /** The window the top list and count come from (#1388). */
  season: '90D' | '30D' | '7D'
  topTraders: Array<{
    // Human-readable label (truncated wallet / real handle) — never a fabricated "Trader N".
    displayName: string
    // Value to build the /trader/<id> link from; empty string when no valid target exists.
    linkTarget: string
    // Stable unique identity (composite key) used for React keys.
    sourceTraderId: string
    arena_score: number | null
    roi: number | null
    pnl: number | null
    /**
     * Verified settlement currency of `pnl` (#802 / #875); null = not verified,
     * and the PnL is then withheld rather than shown with a guessed "$".
     */
    pnlCurrency: PnlSettlementCurrency | null
    rank: number
    /** Rank board of rank / pnl (#728): a USDx rank restarts at 1, PnL is USDx. */
    rankBoard: RankBoard
  }>
}

const PUBLIC_RANKED_EXCHANGE_COLUMNS =
  'source,source_trader_id,handle,arena_score,roi,pnl,win_rate,max_drawdown,rank,score_completeness,metrics_estimated,is_outlier,computed_at,season_id,rank_board,pnl_currency'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function hasPositivePublishedRank(row: unknown, sourceKey: string): row is Record<string, unknown> {
  return (
    isRecord(row) &&
    row.source === sourceKey &&
    typeof row.rank === 'number' &&
    Number.isSafeInteger(row.rank) &&
    row.rank > 0
  )
}

function exactCountOrUnknown(
  result: { count: number | null; error: unknown },
  minimumVisibleRows: number
): number | null {
  const count = result.count
  if (
    result.error ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count < minimumVisibleRows
  ) {
    return null
  }
  return count
}

// #1388: generateMetadata and the page body both read the board in the same
// request; React's per-request cache makes that one read (a confirmed-empty
// board walks 90D → 30D → 7D, two queries each). The page stays request-
// rendered (force-dynamic, above), so nothing is cached across requests.
const fetchExchangeData = cache(fetchExchangeDataUncached)

async function fetchExchangeDataUncached(sourceKey: string): Promise<ExchangeData | null> {
  const config = EXCHANGE_CONFIG[sourceKey as keyof typeof EXCHANGE_CONFIG]
  if (!config) return null
  if (!isPublicRankingSourceAllowed(sourceKey)) {
    // A known exchange may still be quarantined or retired from the public
    // ranking contract. Do not probe its retained/raw observations here.
    return {
      displayName: config.name,
      sourceKey,
      sourceType: config.sourceType,
      traderCount: null,
      season: '90D',
      boardConfirmed: true,
      topTraders: [],
    }
  }

  const publicCohort = getExchangeSupabase()

  // #1388: a source publishes the windows it has. Some have no 90D board
  // (kucoin only 30D, lbank 7D/30D), so the page shows the first window with
  // published traders, in 90D → 30D → 7D order. "Confirmed empty" needs every
  // window read to succeed empty; an errored or unverified read stops the walk
  // and is never confirmed.
  // A confirmed empty board is reported as the 90D one (the homepage default),
  // so its copy and "full rankings" link do not name the last window tried.
  let first: ExchangeData | null = null
  for (const season of EXCHANGE_BOARD_SEASONS) {
    const board = await fetchExchangeSeasonBoard(publicCohort, sourceKey, config, season)
    if (board.topTraders.length > 0 || !board.boardConfirmed) return board
    first ??= board
  }
  return first
}

const EXCHANGE_BOARD_SEASONS = ['90D', '30D', '7D'] as const
const SEASON_LABEL_KEY = { '90D': 'days90', '30D': 'days30', '7D': 'days7' } as const
type ExchangeBoardSeason = (typeof EXCHANGE_BOARD_SEASONS)[number]

async function fetchExchangeSeasonBoard(
  publicCohort: ReturnType<typeof getExchangeSupabase>,
  sourceKey: string,
  config: (typeof EXCHANGE_CONFIG)[keyof typeof EXCHANGE_CONFIG],
  season: ExchangeBoardSeason
): Promise<ExchangeData> {
  // "N ranked traders" counts traders with performance in the period, the
  // same population as the homepage count (get_hero_stats). Idle-window rows
  // (no ROI and no PnL) are left out of the count AND of the top list: the two
  // queries must share one predicate, because a count smaller than the rows
  // shown is treated as unknown (exactCountOrUnknown).
  // The count is the sealed one (20261130122719: published minus idle ranks of
  // the served cohort) when recorded; otherwise the view is counted as before.
  const [topResult, sealedCounts] = await Promise.all([
    publicCountCohort(
      publicCohort
        .from('public_ranked_leaderboard')
        .select(PUBLIC_RANKED_EXCHANGE_COLUMNS)
        .eq('source', sourceKey)
        .eq('season_id', season)
    )
      .order('arena_score', { ascending: false, nullsFirst: false })
      .order('rank', { ascending: true, nullsFirst: false })
      .limit(10),
    readPublishedActiveRankCounts(publicCohort, season),
  ])
  // A source without a sealed row is counted in the view (then 0, cheaply).
  const sealedCount = sealedCounts?.get(sourceKey)
  const countResult: { count: number | null; error: unknown } =
    sealedCount !== undefined
      ? { count: sealedCount, error: null }
      : await publicCountCohort(
          publicCohort
            .from('public_ranked_leaderboard')
            .select('*', { count: 'exact', head: true })
            .eq('source', sourceKey)
            .eq('season_id', season)
        )

  const rawTopTraders = Array.isArray(topResult.data) ? topResult.data : []
  const sanitized = sanitizePublicRankingPayload(
    { traders: rawTopTraders, period: season },
    { expectedPeriod: season }
  ) as { traders?: unknown[] }
  const safeTopTraders = Array.isArray(sanitized.traders)
    ? sanitized.traders.filter((row) => hasPositivePublishedRank(row, sourceKey))
    : ([] as Record<string, unknown>[])

  // The database view makes this mismatch impossible in a healthy deployment.
  // If an older proxy/schema layer returns a row that fails its public proof,
  // suppress the complete preview rather than silently promoting later rows.
  const topCohortVerified = !topResult.error && safeTopTraders.length === rawTopTraders.length
  const topTraders = (topCohortVerified ? safeTopTraders : []).slice(0, 10).map((t) => {
    const sourceTraderId = typeof t.source_trader_id === 'string' ? t.source_trader_id : ''
    // Show the real handle, falling back to the wallet address (never a
    // fabricated "Trader N").
    const label = typeof t.handle === 'string' && t.handle ? t.handle : sourceTraderId
    // Link by the trader id, as the main ranking rows do (#1314): a handle is not
    // unique and may hold characters ("10,000% ROI …") or a masked e-mail that
    // the profile lookup cannot resolve, which landed on "Trader not found".
    const linkTarget = sourceTraderId
    return {
      displayName: label ? formatDisplayName(label, sourceKey, sourceTraderId) : `#${t.rank}`,
      linkTarget,
      sourceTraderId,
      arena_score: finiteOrNull(t.arena_score),
      roi: finiteOrNull(t.roi),
      pnl: finiteOrNull(t.pnl),
      pnlCurrency: publishedPnlCurrency(t.pnl, t.pnl_currency),
      rank: Number(t.rank),
      rankBoard: rankBoardOfRow(t),
    }
  })

  return {
    displayName: config.name,
    sourceKey,
    sourceType: config.sourceType,
    traderCount: exactCountOrUnknown(countResult, topTraders.length),
    season,
    boardConfirmed: topCohortVerified,
    topTraders,
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const sourceKey = resolveExchangeSlug(slug)
  const config = EXCHANGE_CONFIG[sourceKey as keyof typeof EXCHANGE_CONFIG]

  // 已退役或不存在的来源：页面本体会渲染 404 视图（见 ExchangeLandingPage）。
  // 这里不抛 notFound()：metadata 在 loading.tsx 外壳以 HTTP 200 发出之后才流出，
  // 晚到的 notFound() 改不了状态码，HTML 里留下的是根布局的「index, follow」，
  // 任意 /exchange/<乱写> 都成了可被收录的软 404（#1241）。改为明确输出 noindex，
  // 与交易员页的 NOT_FOUND_METADATA 做法一致。
  if (!config || isRetiredSource(sourceKey)) {
    return { title: 'Exchange Not Found', robots: { index: false, follow: false } }
  }

  const displayName = config.name
  const data = await fetchExchangeData(sourceKey).catch(() => null)
  const traderCount = data?.traderCount ?? null
  // #1388: a confirmed empty board is thin ("no published ranking yet"), so it
  // leaves the index until the source is back; links still pass (follow). A
  // failed read (data null, or an unverified/errored top query) keeps the page
  // indexed: one transient error must not drop it.
  const confirmedEmpty = data !== null && data.boardConfirmed && data.topTraders.length === 0
  const topTrader = data?.topTraders?.[0]

  // Root layout template appends ' | Arena' to the metadata title; keep it out
  // here to avoid a doubled '… | Arena | Arena'. OG/Twitter bypass the template.
  const title = `${displayName} Top Traders & Rankings`
  const ogTitle = `${title} | Arena`
  const description =
    traderCount !== null && traderCount > 0
      ? `Explore ${traderCount.toLocaleString()} ranked ${displayName} traders on Arena. ${topTrader ? `Top trader: ${topTrader.displayName}${topTrader.roi != null ? ` (${topTrader.roi >= 0 ? '+' : ''}${topTrader.roi.toFixed(1)}% ROI)` : ''}.` : ''} Compare Arena Scores, ROI, PnL, and risk metrics.`
      : `View ${displayName} crypto trader rankings on Arena. Compare performance, Arena Scores, ROI, and PnL across top traders.`

  const ogImageUrl = `${BASE_URL}/api/og/exchange?exchange=${encodeURIComponent(sourceKey)}`
  // 下划线与连字符两种写法都能访问，规范网址统一成连字符形式。
  const canonicalUrl = `${BASE_URL}/exchange/${slug.replace(/_/g, '-')}`

  return {
    title,
    description,
    openGraph: {
      title: ogTitle,
      description,
      url: canonicalUrl,
      siteName: 'Arena',
      type: 'website',
      images: [
        {
          url: ogImageUrl,
          width: 1200,
          height: 630,
          alt: `${displayName} trader rankings on Arena`,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: ogTitle,
      description: description.length > 160 ? description.substring(0, 157) + '...' : description,
      images: [ogImageUrl],
      creator: '@arenafi',
      site: '@arenafi',
    },
    alternates: { canonical: canonicalUrl },
    ...(confirmedEmpty ? { robots: { index: false, follow: true } } : {}),
  }
}

export default async function ExchangeLandingPage({
  params,
}: {
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const sourceKey = resolveExchangeSlug(slug)
  const config = EXCHANGE_CONFIG[sourceKey as keyof typeof EXCHANGE_CONFIG]

  // 已退役或不存在的来源：原地渲染应用内 404 视图，不抛 notFound()（#1295）。
  // 页面在 loading.tsx 边界里渲染，外壳已以 HTTP 200 发出，此时抛出的
  // notFound() 只能在浏览器里处理（React #419）。generateMetadata 对同样的
  // 来源输出 noindex（#1241），与交易员页的做法一致。
  if (!config || isRetiredSource(sourceKey)) {
    return <NotFoundContent inAppShell />
  }

  const data = await fetchExchangeData(sourceKey)
  const canonicalSlug = slug.replace(/_/g, '-')

  if (!data) {
    // Fallback: redirect to homepage with exchange filter if data fetch fails
    redirect(`/?ex=${encodeURIComponent(sourceKey)}`)
  }

  // JSON-LD structured data
  // Schema.org `numberOfItems` must be a real total, not the ten-row preview.
  // When the exact public-view count is unavailable, omit this count-bearing
  // schema rather than publishing a synthetic coverage claim.
  // No ranked row means the source has no published board right now (withdrawn,
  // empty, or not publicly rankable): the page says so in words instead of
  // "0 ranked traders" / "Unknown ranked traders", and publishes no
  // count-bearing schema. Rows with an unknown total keep the "unknown" wording.
  const boardEmpty = data.topTraders.length === 0
  const publishedCount = boardEmpty ? null : data.traderCount
  const collectionPageJsonLd =
    publishedCount === null
      ? null
      : generateExchangeCollectionPageSchema({
          name: data.displayName,
          slug: canonicalSlug,
          sourceType: data.sourceType,
          traderCount: publishedCount,
          topTraders: data.topTraders.map((t) => ({
            handle: t.displayName,
            ...(t.sourceTraderId
              ? {
                  url: `${BASE_URL}${traderCanonicalPath({ sourceTraderId: t.sourceTraderId, source: sourceKey })}`,
                }
              : {}),
            arenaScore: t.arena_score,
            roi: t.roi,
          })),
        } satisfies ExchangeSchemaInput)
  const breadcrumbJsonLd = generateBreadcrumbSchema([
    { name: 'Arena', url: BASE_URL },
    { name: 'Rankings', url: `${BASE_URL}/` },
    { name: `${data.displayName} Rankings`, url: `${BASE_URL}/exchange/${canonicalSlug}` },
  ])

  // Localized page chrome (labels/headings/body). Metadata above stays English
  // for stable SEO/OG; visible page content follows the visitor's language.
  const { t } = await getServerTranslation()
  const sourceTypeLabel =
    data.sourceType === 'futures'
      ? t('exchangePageTypeFutures')
      : data.sourceType === 'spot'
        ? t('exchangePageTypeSpot')
        : t('exchangePageTypeDefi')

  const scopeKey = sourcePopulationScopeKey(sourceKey)
  const scopeNote = scopeKey ? t(scopeKey).replace(/\{name\}/g, data.displayName) : null

  const fillCopy = (publishedKey: string, emptyKey: string) =>
    t(boardEmpty ? emptyKey : publishedKey)
      .replace(
        '{count}',
        data.traderCount === null ? t('dataUnknown') : data.traderCount.toLocaleString()
      )
      .replace(/\{name\}/g, data.displayName)
      .replace('{type}', sourceTypeLabel)
      // #1388: the window the board comes from, not always 90D.
      .replace('{period}', t(SEASON_LABEL_KEY[data.season]))

  return (
    <>
      {collectionPageJsonLd ? <JsonLd data={collectionPageJsonLd} /> : null}
      <JsonLd data={breadcrumbJsonLd} />
      <div style={{ maxWidth: 960, margin: '0 auto', padding: '32px 16px' }}>
        {/* Same trail as breadcrumbJsonLd above. */}
        <div style={{ marginBottom: tokens.spacing[4] }}>
          <Breadcrumb
            items={[{ label: t('leaderboardBreadcrumb'), href: '/' }, { label: data.displayName }]}
          />
        </div>
        {/* Header */}
        <PageHeader
          title={t('exchangePageTitle').replace('{name}', data.displayName)}
          subtitle={fillCopy('exchangePageSubtitle', 'exchangePageSubtitleEmpty')}
        />
        {scopeNote ? (
          <p
            data-testid="exchange-population-scope"
            style={{
              fontSize: tokens.typography.fontSize.sm,
              lineHeight: 1.6,
              color: 'var(--text-secondary)',
              margin: '-8px 0 24px',
            }}
          >
            {scopeNote}
          </p>
        ) : null}

        {/* Top traders table */}
        {data.topTraders.length > 0 && (
          <div style={{ marginBottom: 32 }}>
            <h2
              style={{
                fontSize: 18,
                fontWeight: 700,
                margin: '0 0 16px',
                color: 'var(--text-primary, #fff)',
              }}
            >
              {t('exchangePageTop10')}
            </h2>
            {/* #696: phones truncate the name, never the figures. #907: a phone
                shows rank, trader, score and ROI only (PnL is .hide-mobile), so
                the table fits the page without sideways scrolling
                (.exch-top-table in globals.css). */}
            <div style={{ overflowX: 'auto' }}>
              <table
                className="exch-top-table"
                style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}
              >
                <thead>
                  <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                    <th
                      className="exch-top-col-rank"
                      aria-label={t('exchangePageColRank')}
                      style={{
                        textAlign: 'left',
                        padding: '10px 12px',
                        color: 'var(--text-secondary, rgba(255,255,255,0.5))',
                        fontWeight: 600,
                        fontSize: 12,
                        letterSpacing: '0.5px',
                      }}
                    >
                      {/* #933: a phone shows "#" — the full header set the column
                          to 64px for a 1–10 number and starved the trader name. */}
                      <span className="hide-mobile">{t('exchangePageColRank')}</span>
                      <span className="exch-top-rank-short" aria-hidden="true">
                        #
                      </span>
                    </th>
                    <th
                      style={{
                        textAlign: 'left',
                        padding: '10px 12px',
                        color: 'var(--text-secondary, rgba(255,255,255,0.5))',
                        fontWeight: 600,
                        fontSize: 12,
                        letterSpacing: '0.5px',
                      }}
                    >
                      {t('exchangePageColTrader')}
                    </th>
                    <th
                      className="exch-top-col-score"
                      style={{
                        textAlign: 'right',
                        padding: '10px 12px',
                        color: 'var(--text-secondary, rgba(255,255,255,0.5))',
                        fontWeight: 600,
                        fontSize: 12,
                        letterSpacing: '0.5px',
                      }}
                    >
                      {t('exchangePageColScore')}
                    </th>
                    <th
                      className="exch-top-col-roi"
                      style={{
                        textAlign: 'right',
                        padding: '10px 12px',
                        color: 'var(--text-secondary, rgba(255,255,255,0.5))',
                        fontWeight: 600,
                        fontSize: 12,
                        letterSpacing: '0.5px',
                      }}
                    >
                      {/* #1388: the window the list comes from (90D, else 30D, else 7D). */}
                      {t('exchangePageColRoi').replace(
                        '{period}',
                        t(SEASON_LABEL_KEY[data.season])
                      )}
                    </th>
                    <th
                      className="hide-mobile"
                      style={{
                        textAlign: 'right',
                        padding: '10px 12px',
                        color: 'var(--text-secondary, rgba(255,255,255,0.5))',
                        fontWeight: 600,
                        fontSize: 12,
                        letterSpacing: '0.5px',
                      }}
                    >
                      {t('exchangePageColPnl')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.topTraders.map((trader, index) => (
                    <tr
                      key={trader.sourceTraderId || trader.rank}
                      style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}
                    >
                      <td
                        style={{
                          padding: '12px',
                          color: 'var(--text-secondary, rgba(255,255,255,0.6))',
                          fontWeight: 600,
                        }}
                      >
                        {/* Rank within this exchange: rows are this source's board in
                            Arena Score order. The stored `rank` is the cross-exchange
                            rank and read as a confusing "#523" here (#694).
                            Plain number like the homepage ranking (#696). */}
                        {index + 1}
                      </td>
                      <td className="exch-top-col-trader" style={{ padding: '4px 12px' }}>
                        {/* #907: an initial-letter avatar placeholder (the board
                            carries no avatar; desktop only, drawn by CSS from
                            data-initial) and a chevron marking the name as a link. */}
                        <span className="exch-top-trader">
                          <span
                            className="exch-top-avatar"
                            data-initial={getAvatarInitial(trader.displayName)}
                            aria-hidden="true"
                          />
                          {trader.linkTarget ? (
                            <a
                              href={traderProfilePath(trader.linkTarget, sourceKey)}
                              className="exch-top-link"
                              title={trader.displayName}
                              style={{
                                // Mobile tap target ≥28px: the link fills the row height
                                // the cell padding used to provide.
                                display: 'inline-flex',
                                alignItems: 'center',
                                minHeight: 36,
                                color: 'var(--text-primary, #fff)',
                                fontWeight: 600,
                                textDecoration: 'none',
                              }}
                            >
                              {/* The ellipsis lives on this inner span: on the
                                  inline-flex link itself it never applied, so
                                  phone names were cut mid-letter. */}
                              <span className="exch-top-name">{trader.displayName}</span>
                              <span className="exch-top-chevron hide-mobile" aria-hidden="true">
                                ›
                              </span>
                            </a>
                          ) : (
                            <span
                              className="exch-top-name"
                              title={trader.displayName}
                              style={{ color: 'var(--text-primary, #fff)', fontWeight: 600 }}
                            >
                              {trader.displayName}
                            </span>
                          )}
                        </span>
                      </td>
                      <td
                        style={{
                          padding: '12px',
                          textAlign: 'right',

                          color: 'var(--color-rank-gold)',
                          fontWeight: 700,
                        }}
                      >
                        {trader.arena_score != null ? formatScoreWhole(trader.arena_score) : '—'}
                      </td>
                      <td
                        style={{
                          padding: '12px',
                          textAlign: 'right',
                          fontWeight: 600,
                          color:
                            trader.roi != null
                              ? trader.roi >= 0
                                ? 'var(--color-accent-success)'
                                : 'var(--color-accent-error)'
                              : 'var(--text-secondary, rgba(255,255,255,0.5))',
                        }}
                      >
                        {formatROI(trader.roi)}
                      </td>
                      {/* #875: same rule as the homepage rows (#802) — the verified
                          settlement currency as a suffix ("+122.0K USDT"), never a
                          guessed "$"; an unverified unit withholds the value. */}
                      {(() => {
                        const pnlText = formatVerifiedPnl(trader.pnl, trader.pnlCurrency)
                        const shown = pnlText !== NULL_DISPLAY && trader.pnl != null
                        const withheld = !shown && trader.pnl != null
                        return (
                          <td
                            className="hide-mobile"
                            title={withheld ? t('pnlCurrencyUnverified') : undefined}
                            aria-label={withheld ? t('pnlCurrencyUnverified') : undefined}
                            style={{
                              padding: '12px',
                              textAlign: 'right',
                              fontWeight: 600,
                              color: shown
                                ? (trader.pnl as number) >= 0
                                  ? 'var(--color-accent-success)'
                                  : 'var(--color-accent-error)'
                                : 'var(--text-secondary, rgba(255,255,255,0.5))',
                            }}
                          >
                            {pnlText}
                          </td>
                        )
                      })()}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* CTA */}
        <div style={{ textAlign: 'center', padding: '24px 0' }}>
          <a
            // #1388: open the full board on the window this page shows (90D is
            // the homepage default, so it is left out of the URL).
            href={`/?ex=${encodeURIComponent(sourceKey)}${data.season === '90D' ? '' : `&range=${data.season}`}`}
            style={{
              display: 'inline-block',
              padding: '12px 32px',
              borderRadius: 8,
              // eslint-disable-next-line no-restricted-syntax -- vivid CTA gradient by design (no token equivalent)
              background: 'linear-gradient(135deg, #8B5CF6, #6366f1)',
              color: 'var(--color-on-accent)',
              fontWeight: 700,
              fontSize: 15,
              textDecoration: 'none',
            }}
          >
            {t('exchangePageCta').replace('{name}', data.displayName)}
          </a>
        </div>

        {/* SEO content block */}
        <div
          style={{
            marginTop: 32,
            padding: '24px 0',
            borderTop: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          <h2
            style={{
              fontSize: 16,
              fontWeight: 700,
              margin: '0 0 12px',
              color: 'var(--text-primary, #fff)',
            }}
          >
            {t('exchangePageAboutTitle').replace('{name}', data.displayName)}
          </h2>
          <p
            style={{
              fontSize: 14,
              lineHeight: 1.7,
              color: 'var(--text-secondary, rgba(255,255,255,0.6))',
              margin: 0,
            }}
          >
            {fillCopy('exchangePageAboutBody', 'exchangePageAboutBodyEmpty')}
          </p>
        </div>
      </div>
    </>
  )
}
