import { formatScoreWhole } from '@/lib/utils/format'
import { publicTraderName } from './public-trader-name'
import type { Metadata } from 'next'
import { cache } from 'react'
import { unstable_cache } from 'next/cache'
import { notFound } from 'next/navigation'
import { getReadReplica } from '@/lib/supabase/read-replica'
import { JsonLd } from '@/app/components/Providers/JsonLd'
import { EXCHANGE_CONFIG } from '@/lib/constants/exchanges'
import TraderProfileClient, { type UnregisteredTraderData } from './TraderProfileClient'
import { ErrorBoundary } from '@/app/components/utils/ErrorBoundary'
import TraderNotFound from './not-found'
import { getTraderDetail, toTraderPageData } from '@/lib/data/unified'
import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import { isDeadPlatform } from '@/lib/constants/exchanges'
import { isRetiredSource } from '@/lib/constants/retired-sources'
import { getDataMode } from '@/lib/constants/serving-cutover'
import {
  resolveServingTraderOutcome,
  SERVING_RESOLVE_ERRORED,
  type ServingResolved,
} from '@/lib/data/serving/resolve'
import { getPublicFirstScreen, synthesizeFirstScreen } from '@/lib/data/serving/first-screen'
import { headlineWindowFor } from '@/lib/data/serving/headline-window'
import { fetchSimilarTraders } from '@/lib/data/trader/similar'
import { getSourceCapabilities } from '@/lib/data/serving/capabilities'
import { getTraderAvatarSrc } from '@/lib/utils/avatar'
import { raceWithFallback } from '@/lib/utils/race-with-fallback'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import TraderServerSummary, { type TraderSummarySimilar } from './TraderServerSummary'
import { getServerTranslation } from '@/lib/i18n/server'
import {
  LOOKUP_UNAVAILABLE,
  requestedPlatform,
  resolveProfileIdentity,
  type Unavailable,
} from './profile-identity'
import { traderCanonicalPath, traderProfilePath } from '@/lib/seo/trader-url'
import { scoreDisplayState, withoutScores, type IdleWindows } from './idle-window'
import { ninetyDayHeadline } from './header-period'
import { BASE_URL } from '@/lib/constants/urls'
import {
  generateTraderProfilePageSchema,
  generateBreadcrumbSchema,
  type TraderSchemaInput,
} from '@/lib/seo/structured-data'
import { SSR_QUERY_TIMEOUT_MS, SERVING_RESOLVE_TIMEOUT_MS } from '@/lib/constants/timeouts'
import { logger } from '@/lib/logger'
import { getVerifiedTraderKeys, verifiedTraderKey } from '@/lib/data/verified-traders'
import { findClaimedUserHandleByIdentity } from '@/lib/identity/claimed-trader'
import { parseWinRateBasis } from '@/lib/utils/win-rate-basis'
import {
  fetchPublicProfileRankingRows,
  isIdleOnlyProfile,
  isProvenUnrankedProfile,
  isPublicSourceCohortPublished,
  PUBLIC_PROFILE_RANKING_PERIODS,
} from '@/lib/data/trader/public-profile-ranking'

// Derive display names from central config
const EXCHANGE_DISPLAY: Record<string, string> = Object.fromEntries(
  Object.entries(EXCHANGE_CONFIG).map(([k, v]) => [k, v.name])
)

// ---------------------------------------------------------------------------
// unstable_cache wrappers below are restricted to identity/capability lookups.
// Rank-bearing payloads intentionally bypass cross-request caches so each
// render observes the current sealed public cohort.
// ---------------------------------------------------------------------------

const cachedResolveTraderISR = unstable_cache(
  async (handle: string, platform: string | undefined) => {
    const result = await resolveTraderIdentity(getReadReplica(), { handle, platform })
    // Throw so unstable_cache caches neither a miss nor a failure: a transient
    // DB error must not cause 5 minutes of 404s.
    if (result.status === 'error') throw new Error('TRADER_RESOLVE_ERROR')
    if (result.status !== 'found') throw new Error('TRADER_RESOLVE_NULL')
    return result.identity
  },
  ['trader-resolve'],
  { revalidate: 300, tags: ['trader-profile'] }
)

// React cache() deduplicates the ISR-cached call within a single request.
// Both generateMetadata and the page component call this — one DB round-trip.
// Catches the TRADER_RESOLVE_NULL sentinel so callers get null (not an exception).
//
// Timeout (3s): during compute-leaderboard cron contention, identity resolution
// can take 30+ seconds (the underlying queries against `traders` and
// `leaderboard_ranks` block on the same row locks the cron is upserting).
// Without a timeout, the ENTIRE page.tsx await chain stalls at the resolve
// step and the user sees an indefinite hang. With a 3s timeout, slow paths
// resolve to null → page.tsx calls notFound() → user sees a fast 404 instead.
// Stale cached resolves still hit the unstable_cache layer immediately.
//
// AbortSignal.timeout actually cancels the underlying HTTP request to
// PostgREST, freeing the connection. Promise.race just abandons it.
// Sentinel to distinguish "not found" from "timed out / error".
// ROOT-ROOT CAUSE FIX: Previously both returned null → 404.
// Now timeout/error returns LOOKUP_UNAVAILABLE → generateMetadata skips notFound()
// and lets the page render with client-side retry (TraderProfileClient).
type ResolveResult =
  | Awaited<ReturnType<typeof cachedResolveTraderISR>>
  | null
  | typeof LOOKUP_UNAVAILABLE

const cachedResolveTrader = cache(
  async (handle: string, platform?: string): Promise<ResolveResult> => {
    try {
      const result = await Promise.race([
        cachedResolveTraderISR(handle, platform),
        new Promise<typeof LOOKUP_UNAVAILABLE>((resolve) =>
          setTimeout(() => resolve(LOOKUP_UNAVAILABLE), SSR_QUERY_TIMEOUT_MS)
        ),
      ])
      return result
    } catch (err) {
      // TRADER_RESOLVE_NULL = no unique trader (not found or ambiguous; thrown so
      // unstable_cache does not cache null). Convert to null so callers can check.
      if (err instanceof Error && err.message === 'TRADER_RESOLVE_NULL') {
        return null
      }
      // Real DB failures — return unavailable so page doesn't 404 valid traders
      logger.error(
        '[trader/page] resolveTraderIdentity failed:',
        err instanceof Error ? err.message : err
      )
      return LOOKUP_UNAVAILABLE
    }
  }
)

// SSR hard timeout — must complete within the SSR budget or page renders
// without detail data. Without this, during compute-leaderboard cron
// contention the underlying queries spike to 15-30s, the entire page.tsx
// await chain blocks, and Next.js never streams past the Suspense placeholders.
// Search bots see <main><!--$?--><template id="B:1"></template><!--/$--></main>
// with NO content and NO JSON-LD. Falling back to null lets the page
// render the SSR shell + JsonLd immediately, and TraderProfileClient
// fetches fresh data client-side.
//
// NOTE: The individual queries inside getTraderDetail now carry their own
// AbortSignal.timeout (SSR_HEAVY_QUERY_TIMEOUT_MS) which actually cancels
// the HTTP request. This outer Promise.race is a safety net only.
const SSR_DETAIL_TIMEOUT_MS = SSR_QUERY_TIMEOUT_MS + 1000 // 4s: 1s headroom over inner AbortSignal
const getCurrentPublicTraderDetail = async (platform: string, traderKey: string) => {
  try {
    return await Promise.race([
      getTraderDetail(getReadReplica(), {
        platform,
        traderKey,
      }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), SSR_DETAIL_TIMEOUT_MS)),
    ])
  } catch (err) {
    // The reader itself returns null for an unresolvable profile; database
    // failures remain observable but must not block the page shell.
    const msg = err instanceof Error ? err.message : String(err)
    logger.error('[trader/page] getTraderDetail failed:', msg)
    return null
  }
}

// ---------------------------------------------------------------------------
// ARENA_DATA_SPEC v1.2 serving branch (spec §2.4-1): for sources cut over to
// the arena.* read path, the first screen comes from ONE RPC (identity +
// latest passing board entries) instead of the legacy ~11-query detail
// fetch. Same caching + timeout scaffolding as the legacy path.
// ---------------------------------------------------------------------------

const cachedServingResolveISR = unstable_cache(
  async (handle: string, source: string | undefined) => {
    const result = await resolveServingTraderOutcome(getReadReplica(), { handle, source })
    // Neither a failed lookup nor a null may be cached; only the latter is a not-found.
    if (result === SERVING_RESOLVE_ERRORED) throw new Error('TRADER_RESOLVE_ERRORED')
    if (!result) throw new Error('TRADER_RESOLVE_NULL') // never cache null
    return result
  },
  ['trader-serving-resolve'],
  { revalidate: 300, tags: ['trader-profile'] }
)

// Sentinel for "the cached/replica path TIMED OUT" — distinct from a genuine
// null (trader not found). ROOT-CAUSE FIX (2026-06-15): a timeout here used to
// collapse to null → the body fell into legacy mode → notFound() → a VALID
// serving trader got a route-cached "Trader Not Found" for 5 min. Observed on
// okx: curl (single request) resolved 10/10, but a real browser failed ~every
// time — the page render competes with its OWN concurrent asset/prefetch
// requests for a pooled connection, and acquisition (not the ~0.1s RPC) blew
// the tight 3s budget. Two defenses: (1) a generous SERVING_RESOLVE_TIMEOUT_MS
// ceiling so slow connection-acquisition still completes (a genuine not-found
// returns fast — the ISR wrapper throws immediately on null), and (2) one
// direct retry on timeout, bypassing the contended unstable_cache layer.
const SERVING_RESOLVE_TIMEOUT = Symbol('serving-resolve-timeout')

// A lookup that threw or timed out twice is UNAVAILABLE, not "no such trader".
// resolveProfileIdentity (./profile-identity) must tell the two apart — a serving-only trader has no
// legacy row, so collapsing a contended lookup to null stamped valid traders
// with "Trader Not Found" + noindex.

const cachedServingResolveOutcome = cache(
  async (handle: string, source?: string): Promise<ServingResolved | null | Unavailable> => {
    try {
      const raced = await Promise.race([
        cachedServingResolveISR(handle, source),
        new Promise<typeof SERVING_RESOLVE_TIMEOUT>((resolve) =>
          setTimeout(() => resolve(SERVING_RESOLVE_TIMEOUT), SERVING_RESOLVE_TIMEOUT_MS)
        ),
      ])
      if (raced !== SERVING_RESOLVE_TIMEOUT) return raced
    } catch (err) {
      if (err instanceof Error && err.message === 'TRADER_RESOLVE_NULL') return null
      logger.error(
        '[trader/page] resolveServingTrader failed:',
        err instanceof Error ? err.message : err
      )
      return LOOKUP_UNAVAILABLE
    }

    // Timed out: one direct retry, bypassing the (contended) unstable_cache layer.
    try {
      return await Promise.race([
        resolveServingTraderOutcome(getReadReplica(), { handle, source }).then((outcome) =>
          outcome === SERVING_RESOLVE_ERRORED ? LOOKUP_UNAVAILABLE : outcome
        ),
        new Promise<typeof LOOKUP_UNAVAILABLE>((resolve) =>
          setTimeout(() => resolve(LOOKUP_UNAVAILABLE), SERVING_RESOLVE_TIMEOUT_MS)
        ),
      ])
    } catch (err) {
      logger.error(
        '[trader/page] serving resolve retry failed:',
        err instanceof Error ? err.message : err
      )
      return LOOKUP_UNAVAILABLE
    }
  }
)

// Identity rules (platform preference, serving-wins, missing vs unavailable)
// live in ./profile-identity and are unit-tested there; this only injects the
// request-cached lookups. cache() dedupes the call shared by generateMetadata
// and the page.
// One answer per source per request. resolveProfileIdentity asks this for each
// candidate account, and without the memo every call re-tried the cache layer
// (and waited for it to fail) when the cache is down.
const isServingSourceOnce = cache(
  async (source: string) => (await getDataMode(source)) === 'serving'
)

const resolveIdentity = cache((decoded: string, platform: string | undefined) =>
  resolveProfileIdentity<ServingResolved>(
    {
      resolveLegacy: cachedResolveTrader,
      resolveServing: cachedServingResolveOutcome,
      isServingSource: isServingSourceOnce,
      isRetiredSource,
    },
    decoded,
    platform
  )
)

// Similar-trader links in the server summary use the canonical profile URL, so
// they are real internal links to the same URL the target declares canonical.
// The legacy page payload is loosely typed, so the rows are validated here
// rather than cast: anything without a string id + source is dropped.
function toSummarySimilar(traders: unknown): TraderSummarySimilar[] {
  if (!Array.isArray(traders)) return []
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
  const num = (value: unknown) => (typeof value === 'number' ? value : null)
  return traders.flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return []
    const trader = raw as Record<string, unknown>
    const id = text(trader.id)
    const source = text(trader.source)
    if (!id || !source) return []
    const handle = text(trader.handle)
    return [
      {
        name: publicTraderName(handle ?? id, source, id),
        href: traderCanonicalPath({ sourceTraderId: id, source }),
        roi: num(trader.roi_90d),
        arenaScore: num(trader.arena_score),
      },
    ]
  })
}

const SUMMARY_WINDOW_KEY = { '7d': 'days7', '30d': 'days30', '90d': 'days90' } as const

// Metadata for a handle with no public profile. The page renders the
// not-found view in place (see TraderPage) instead of throwing notFound():
// metadata streams after the loading.tsx shell has already been sent with
// HTTP 200, so a late notFound() could only be applied by the browser — the
// server HTML carried no not-found content and React reported error #419.
const NOT_FOUND_METADATA: Metadata = {
  title: 'Trader Not Found',
  robots: { index: false, follow: false },
}

// The first-screen helper overlays current sealed rank/ROI authority. It must
// not sit behind an ISR cache: a withdrawn source has to disappear from the
// header on the next request instead of replaying a prior cohort.
const getCurrentPublicFirstScreen = async (
  source: string,
  traderId: string,
  publicSource: string
): Promise<TraderFirstScreen | null | 'failed'> => {
  try {
    return await raceWithFallback<TraderFirstScreen | null | 'failed'>(
      getPublicFirstScreen(getReadReplica(), source, traderId, publicSource),
      SSR_DETAIL_TIMEOUT_MS,
      'failed',
      () =>
        logger.warn('[trader/page] first screen timed out', {
          source,
          timeoutMs: SSR_DETAIL_TIMEOUT_MS,
        })
    )
  } catch (err) {
    logger.error(
      '[trader/page] getCurrentPublicFirstScreen failed:',
      err instanceof Error ? err.message : String(err)
    )
    return 'failed'
  }
}

// Capability matrix is near-static (spec §6) — 1h revalidate, best-effort.
const cachedCapabilitiesISR = unstable_cache(
  async () => getSourceCapabilities(getReadReplica()),
  ['arena-source-capabilities'],
  { revalidate: 3600 }
)
const cachedCapabilities = async (): Promise<
  Awaited<ReturnType<typeof cachedCapabilitiesISR>> | Record<string, never>
> => {
  try {
    // The client refills a missing matrix (useSourceCapabilities).
    return await raceWithFallback<
      Awaited<ReturnType<typeof cachedCapabilitiesISR>> | Record<string, never>
    >(cachedCapabilitiesISR(), 2_000, {}, () =>
      logger.warn('[trader/page] source capabilities timed out after 2s')
    )
  } catch (err) {
    logger.error('[trader/page] source capabilities read failed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return {}
  }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Per-timeframe Arena Score sub-scores + trading style for the serving path.
// The serving three-tab data (arena_core_modules) carries raw stats only.
// Rank-derived fields therefore come from the sealed public ranking cohort,
// where partial/estimated observations are absent rather than zero-filled.
async function getCurrentPublicServingScores(platform: string, traderKey: string) {
  const cohort = await fetchPublicProfileRankingRows(getReadReplica(), {
    source: platform,
    sourceTraderId: traderKey,
    periods: PUBLIC_PROFILE_RANKING_PERIODS,
  })
  return cohort.rows.map((row) => {
    // An idle-window row (no ROI and no PnL in the period) is ranked but was not
    // scored: it carries no score or sub-scores to any score surface.
    const idle = row.idle_window === true
    const scored = (value: unknown) => (idle ? null : finiteOrNull(value))
    return {
      season_id: row.season_id,
      idle_window: idle,
      arena_score: scored(row.arena_score),
      arena_score_v3: scored(row.arena_score_v3),
      profitability_score: scored(row.profitability_score),
      risk_control_score: scored(row.risk_control_score),
      execution_score: scored(row.execution_score),
      score_completeness:
        typeof row.score_completeness === 'string' || typeof row.score_completeness === 'number'
          ? row.score_completeness
          : null,
      trading_style: typeof row.trading_style === 'string' ? row.trading_style : null,
      style_confidence: finiteOrNull(row.style_confidence),
      avg_holding_hours: finiteOrNull(row.avg_holding_hours),
      // #630: the basis labels the published win rate of this period only.
      win_rate_basis:
        finiteOrNull(row.win_rate) !== null && typeof row.win_rate_basis === 'string'
          ? row.win_rate_basis
          : null,
    }
  })
}

// Metadata is rank-bearing, so it deliberately reads the current sealed cohort
// instead of a cross-request cached payload. All periods are read in the one
// query: the title uses the 90D row, and indexability needs to know whether
// the trader is ranked in ANY period (see isProvenUnrankedProfile).
//
// Request-deduplicated (React cache), never persisted: generateMetadata and the
// page body both need it, and both must describe the same sealed cohort.
const getCurrentPublicLeaderboardMeta = cache(async (platform: string, traderKey: string) => {
  const supabase = getReadReplica()
  const cohort = await fetchPublicProfileRankingRows(supabase, {
    source: platform,
    sourceTraderId: traderKey,
    periods: PUBLIC_PROFILE_RANKING_PERIODS,
  })
  const row = cohort.rows.find((candidate) => candidate.season_id === '90D')
  // Only a cleanly empty read asks the second question; a ranked trader or a
  // failed read never pays for it.
  const provenUnranked =
    cohort.rankingVisibilityReason === 'public_rank_unavailable' &&
    isProvenUnrankedProfile(
      cohort,
      await isPublicSourceCohortPublished(
        supabase,
        platform,
        AbortSignal.timeout(SSR_QUERY_TIMEOUT_MS)
      )
    )
  return {
    provenUnranked,
    idleOnly: isIdleOnlyProfile(cohort),
    // Periods in which the account is ranked but did no trading (idle window):
    // it has a rank there, and no score, breakdown or comparable peers.
    idleSeasons: cohort.rows.filter((r) => r.idle_window === true).map((r) => r.season_id),
    row: row
      ? {
          rank: row.rank,
          arena_score: finiteOrNull(row.arena_score),
          roi: finiteOrNull(row.roi),
          pnl: finiteOrNull(row.pnl),
          idle: row.idle_window === true,
          rankBoard: typeof row.rank_board === 'string' ? row.rank_board : null,
        }
      : null,
  }
})

/**
 * The periods in which this account is ranked but idle, or null when the
 * ranking could not be read. A failed read is logged and reported as UNKNOWN:
 * the page then withholds the score instead of showing a placeholder as one.
 */
async function getIdleWindows(platform: string, traderKey: string): Promise<IdleWindows> {
  try {
    return (await getCurrentPublicLeaderboardMeta(platform, traderKey)).idleSeasons
  } catch (err) {
    logger.error('[trader/page] idle-window read failed; score withheld', {
      platform,
      error: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

// Request-deduplicated but never persistently cached: claimed ownership is an
// authorization/privacy projection. Unlink must remove owner routing on the
// next request instead of waiting for an ISR cache entry to expire.
const findUserHandleByTraderFresh = cache(
  async (source: string, traderId: string): Promise<string | null> => {
    try {
      return await findClaimedUserHandleByIdentity(getReadReplica(), { source, traderId })
    } catch {
      return null
    }
  }
)

/**
 * Pre-render top 500 trader pages at build time for faster TTFB and better SEO.
 * Non-pre-rendered handles still work at runtime (dynamicParams = true).
 */
// generateStaticParams REMOVED — its presence causes Vercel to treat
// /trader/[handle] as an ISR route with special routing that rejects
// non-ASCII percent-encoded paths (returns x-matched-path: /500).
// Without it, the route is fully dynamic and Chinese handles work.
// The route remains dynamically rendered because rank-bearing output must not
// outlive the public serving-head proof.

type TraderPageProps = {
  params: Promise<{ handle: string }>
  searchParams: Promise<{ platform?: string | string[] }>
}

export async function generateMetadata({
  params,
  searchParams,
}: TraderPageProps): Promise<Metadata> {
  const { handle } = await params
  const platform = requestedPlatform((await searchParams).platform)
  // Reject absurdly long handles early to prevent cache key bloat and DB abuse
  if (handle.length > 300) return notFound()

  let decoded: string
  try {
    decoded = decodeURIComponent(handle)
  } catch {
    decoded = handle
  }
  const BASE = BASE_URL

  // ---------- resolve trader identity ----------
  const identity = await resolveIdentity(decoded, platform)

  // A missing trader gets noindex metadata and an in-place not-found view
  // (see NOT_FOUND_METADATA). Timeout/error is not "missing": generic metadata
  // is returned and the page retries client-side, so a valid trader is never
  // de-indexed during database contention.
  if (identity.missing) return NOT_FOUND_METADATA

  // The page renders the serving account whenever there is one, so the metadata
  // must describe that same account (name, exchange, rank, canonical) — not a
  // stale legacy row that merely shares the handle.
  const legacy = identity.legacy && identity.legacy !== LOOKUP_UNAVAILABLE ? identity.legacy : null
  const account = identity.serving
    ? {
        handle: identity.serving.nickname,
        // Public-ranking name of the source (alias-aware), not the arena slug.
        platform: identity.publicSource ?? identity.serving.source,
        traderKey: identity.serving.exchangeTraderId,
      }
    : legacy && !isRetiredSource(legacy.platform)
      ? { handle: legacy.handle, platform: legacy.platform, traderKey: legacy.traderKey }
      : null

  const name = publicTraderName(account?.handle || decoded, account?.platform, account?.traderKey)
  const exchange = account ? EXCHANGE_DISPLAY[account.platform] || account.platform : 'Crypto'

  // ---------- fetch leaderboard stats (best-effort, never fails metadata) ----------
  let lr: {
    rank?: number | null
    arena_score?: number | null
    roi?: number | null
    pnl?: number | null
    idle?: boolean
    rankBoard?: string | null
  } | null = null
  let provenUnranked = false
  let idleOnly = false
  if (account) {
    try {
      const meta = await getCurrentPublicLeaderboardMeta(account.platform, account.traderKey)
      lr = meta.row
      provenUnranked = meta.provenUnranked
      idleOnly = meta.idleOnly
    } catch (err) {
      // Leaderboard fetch failure should NOT prevent title generation.
      // The trader name is already known — produce metadata without stats.
      logger.error(
        '[trader/generateMetadata] leaderboardMeta failed:',
        decoded,
        err instanceof Error ? err.message : err
      )
    }
  }

  // An idle-window account (no ROI and no PnL in the period) is ranked at the
  // tail and was not scored: say so, and print no score, ROI or rank figure.
  const idle90d = lr?.idle === true
  const roi = !idle90d && typeof lr?.roi === 'number' ? lr.roi : null
  const score = !idle90d && typeof lr?.arena_score === 'number' ? lr.arena_score : null
  const rank = idle90d ? null : (lr?.rank ?? null)

  const parts = [
    roi != null ? `${roi >= 0 ? '+' : ''}${roi.toFixed(1)}% ROI` : null,
    score != null ? `Arena Score ${formatScoreWhole(score)}` : null,
    rank != null ? `Ranked ${rank}${lr?.rankBoard === 'usdx' ? ' on the USDx board' : ''}` : null,
  ].filter(Boolean)

  const pnl = !idle90d && typeof lr?.pnl === 'number' ? lr.pnl : null
  // USDx-board money is in USDx, not dollars (#728).
  const pnlUnitPrefix = lr?.rankBoard === 'usdx' ? '' : '$'
  const pnlUnitSuffix = lr?.rankBoard === 'usdx' ? ' USDx' : ''

  // Root layout template appends ' | Arena', so the metadata title must NOT
  // include it (else the tab/SEO title doubles to '… | Arena | Arena').
  // OG/Twitter titles are NOT run through the template, so they keep the suffix.
  // 带上交易所名：钱包地址类和跨交易所同名的交易员，标题否则只差一串字符。
  const title = `${name} — ${exchange} Trader Performance & Stats`
  const ogTitle = `${title} | Arena`
  const rawDescription = parts.length
    ? `${name} is a ${exchange} trader with ${parts.join(', ')}${pnl != null ? `. PnL: ${pnlUnitPrefix}${pnl >= 0 ? '+' : ''}${pnl >= 1000 || pnl <= -1000 ? (pnl / 1000).toFixed(1) + 'K' : pnl.toFixed(0)}${pnlUnitSuffix}` : ''}. Track performance history, analytics, and rankings on Arena.`
    : idle90d
      ? `${name} is a ${exchange} trader with no trading in the current 90-day ranking period. View trading history and rankings on Arena.`
      : `${name} is a ${exchange} crypto trader. View performance analytics, trading history, risk metrics, and rankings on Arena.`
  const description =
    rawDescription.length > 160 ? rawDescription.substring(0, 157) + '...' : rawDescription

  const ogParams = new URLSearchParams({ handle: decoded })
  if (roi != null) ogParams.set('roi', roi.toFixed(2))
  if (score != null) ogParams.set('score', score.toFixed(0))
  if (rank != null) ogParams.set('rank', String(rank))
  if (account) ogParams.set('source', account.platform)
  const ogImageUrl = `${BASE}/api/og/trader?${ogParams.toString()}`

  // One canonical per trader, whatever segment the request used: the id form
  // plus ?platform= (see traderCanonicalPath for why the id and not the
  // handle). The page does not redirect on the server; a claimed account's
  // /u/ redirect happens client-side after the composite identity is checked.
  const canonicalPath = account
    ? traderCanonicalPath({
        sourceTraderId: account.traderKey,
        source: account.platform,
      })
    : traderProfilePath(decoded)
  const canonicalUrl = `${BASE}${canonicalPath}`

  return {
    title,
    description,
    openGraph: {
      title: ogTitle,
      description,
      url: canonicalUrl,
      siteName: 'Arena',
      type: 'profile',
      images: [
        { url: ogImageUrl, width: 1200, height: 630, alt: `${name} trading performance card` },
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
    // The board for this source is live and this trader is on none of its
    // periods: the page has no numbers to show. Keep following its links, and
    // drop the tag automatically once the trader is ranked again.
    // Likewise when every period it is ranked in is an idle window (no trading):
    // the profile carries no performance, and it is not in the sitemap either.
    ...(provenUnranked || idleOnly ? { robots: { index: false, follow: true } } : {}),
  }
}

// A generated HTML payload can contain rank/ROI/score. Do not let ISR serve it
// after the source's public serving head has changed or been withdrawn.
export const revalidate = 0

export default async function TraderPage({ params, searchParams }: TraderPageProps) {
  const { handle } = await params
  if (handle.length > 300) notFound()

  // ?platform= selects the account when a handle/id is shared across sources.
  // The route is fully dynamic (revalidate = 0, no generateStaticParams), so the
  // server can read it; it used to be ignored here, which made the server pick
  // an account from the handle alone and left the client to detect the mismatch
  // and re-fetch the right one.
  const platform = requestedPlatform((await searchParams).platform)

  let decodedHandle = handle
  try {
    decodedHandle = decodeURIComponent(handle)
  } catch {
    // Intentionally swallowed: malformed URI encoding, use raw handle string as-is
  }

  // Phase 1 resolves an account before looking up claim ownership. A display
  // handle alone is not an identity: the same raw value can exist on many
  // sources. resolveIdentity is shared (and deduplicated) with metadata.
  const identity = await resolveIdentity(decodedHandle, platform)
  const resolved = identity.legacy

  // ── ARENA_DATA_SPEC v1.2 serving branch (spec §2.4-1) ──
  // ROOT-CAUSE FIX (2026-06-12): ALWAYS consult the arena (serving) resolver and
  // let a serving-mode match WIN over the legacy resolver.
  //
  // Why: the legacy `trader_sources` table still holds stale rows keyed by the
  // same exchange_trader_id/handle as a live serving trader (e.g. id "3355"
  // exists for legacy `xt`/`lbank`/`gateio` AND serving `gate_futures`; the
  // bybit copytrade id exists for both legacy `bybit_spot` and serving
  // `bybit_copytrade`). The old code consulted the serving resolver ONLY when
  // the legacy resolver returned null or already pointed at a serving source —
  // so a stale legacy match to a NON-serving source (xt/bybit_spot) shadowed the
  // correct serving trader, the page rendered in legacy mode, and the client
  // fetched /api/traders/{wrongHandle}?source={staleSource} → 404 → full-page
  // "Trader Not Found" over an HTTP-200 page.
  //
  // The arena resolver (arena_resolve_trader) is authoritative for serving
  // sources, so if it returns a serving-mode trader for this handle we use it
  // unconditionally. This guarantees NO stale legacy row can ever shadow a live
  // serving trader, for any source, present or future.
  const servingResolved = identity.serving
  // Every public-ranking read below (rank overlay, per-period scores, similar
  // traders) and the canonical URL use the public name of the source; the arena
  // slug stays the key for arena.* reads and for what the client is told.
  const publicSource = identity.publicSource ?? servingResolved?.source ?? ''

  if (servingResolved) {
    // Everything here depends only on the resolved identity, so it runs in
    // one parallel batch. Per-TF sub-scores (ScoreBreakdown/header) are
    // best-effort with a 2s cap so they can never extend the batch beyond it.
    const [firstScreenRaw, capabilities, userHandle, verifiedKeys, servingScores] =
      await Promise.all([
        getCurrentPublicFirstScreen(
          servingResolved.source,
          servingResolved.exchangeTraderId,
          publicSource
        ),
        cachedCapabilities(),
        findUserHandleByTraderFresh(servingResolved.source, servingResolved.exchangeTraderId),
        getVerifiedTraderKeys(getReadReplica()),
        raceWithFallback(
          getCurrentPublicServingScores(publicSource, servingResolved.exchangeTraderId).catch(
            (e) => {
              logger.warn('[trader/page] getCurrentPublicServingScores failed', {
                source: servingResolved.source,
                error: String(e),
              })
              return []
            }
          ),
          2_000,
          [],
          // Sub-scores and trading style are left out; nothing refills them.
          () =>
            logger.warn('[trader/page] serving scores timed out after 2s', {
              source: servingResolved.source,
            })
        ),
      ])

    // ROOT-CAUSE FIX (2026-06-11): a serving-only trader (exists only in arena.*,
    // not in legacy trader_sources/leaderboard_ranks) MUST NEVER fall through to
    // the legacy /api/traders endpoint — that endpoint 404s for serving sources,
    // and the client then renders a full-page "Trader Not Found" even though the
    // page itself returned HTTP 200. The previous code passed
    // servingFirstScreen={null} on first-screen timeout, which flipped the client
    // back into legacy mode. Instead, synthesize a minimal first-screen from the
    // already-resolved identity so the client stays in serving mode and renders
    // the three-tab body on its own. entries=[] is a valid empty board, not a
    // missing trader.
    const firstScreen: TraderFirstScreen =
      firstScreenRaw === 'failed' || firstScreenRaw === null
        ? synthesizeFirstScreen(servingResolved, { readFailed: firstScreenRaw === 'failed' })
        : firstScreenRaw

    // Tier-A hero numbers: prefer the 90d board entry (matches rankings).
    const entries = firstScreen.entries ?? []
    const best =
      entries.find((e) => e.timeframe === 90) ??
      entries.find((e) => e.timeframe === 30) ??
      entries[0]
    // Win rate and drawdown here are already the PUBLISHED ranking values: the
    // public overlay replaces the exchange's raw ones (see first-screen.ts).
    const bestWinRate =
      best?.headlineWinRate ??
      (typeof best?.extras.win_rate === 'number' ? (best.extras.win_rate as number) : null)
    // #630: set by the same overlay, only next to the published win rate.
    const bestWinRateBasis =
      bestWinRate !== null ? parseWinRateBasis(best?.extras.win_rate_basis) : null

    const servingTraderData: UnregisteredTraderData = {
      handle: firstScreen.nickname ?? servingResolved.nickname ?? decodedHandle,
      // Spec §1.4 avatar chain: mirror direct → proxied origin → null
      // (null → client renders gradient + initial fallback).
      avatar_url:
        firstScreen.avatarSrc ??
        getTraderAvatarSrc({
          avatarMirrorUrl: servingResolved.avatarMirrorUrl,
          avatarOriginUrl: servingResolved.avatarOriginUrl,
        }),
      source: servingResolved.source,
      // The public alias is this same account (see profile-identity).
      source_aliases: publicSource !== servingResolved.source ? [publicSource] : undefined,
      source_trader_id: servingResolved.exchangeTraderId,
      rank: best?.rank ?? null,
      rank_board: best?.rankBoard ?? null,
      roi: best?.headlineRoi ?? null,
      pnl: best?.headlinePnl?.value ?? null,
      // #802: set together with pnl, only when the published row verified it.
      pnl_currency: best?.headlinePnl?.currency ?? null,
      win_rate: bestWinRate,
      max_drawdown: typeof best?.extras.mdd === 'number' ? (best.extras.mdd as number) : null,
      headline_window: headlineWindowFor(best?.timeframe),
      is_verified_data: verifiedKeys.has(
        verifiedTraderKey(servingResolved.source, servingResolved.exchangeTraderId)
      ),
    }

    // U2-12: similar-traders module regression. The serving three-tab data path
    // (useServingTabData → /core) never carried similarTraders, so OverviewTab's
    // `traderSimilar.length > 0` guard permanently hid the module for serving
    // sources (the default). Legacy path fed it via bridge.ts; serving didn't.
    // Fix: compute it once here server-side using the 90d board score/roi, map
    // to the OverviewTab shape (same shape as bridge.ts:203), and thread it down
    // as serverSimilarTraders. NOT cached: fetchSimilarTraders queries the
    // sealed public cohort on every render (a cached slice could outlive its
    // serving proof); the query carries its own 2s abort so it stays
    // best-effort. It depends on the first-screen board entry, so it runs
    // after the parallel batch above.

    const similarScoreExtra = best?.extras.arena_score
    const similarArenaScore = typeof similarScoreExtra === 'number' ? similarScoreExtra : null
    // An idle account has no score or return to compare by: matching on its
    // zero ROI would only list other idle accounts. No similar traders for it.
    // Judged for the window the profile DISPLAYS (the headline window), which
    // is not always 90D.
    const idleWindows = await getIdleWindows(publicSource, servingResolved.exchangeTraderId)
    const displaySeason = (servingTraderData.headline_window ?? '90d').toUpperCase()
    const displayScoreState = scoreDisplayState(idleWindows, displaySeason)
    servingTraderData.idle_windows = idleWindows
    const serverSimilarTraders = (
      await (
        displayScoreState === 'idle'
          ? Promise.resolve([])
          : fetchSimilarTraders(
              getReadReplica(),
              publicSource,
              servingResolved.exchangeTraderId,
              similarArenaScore,
              servingTraderData.roi ?? null
            )
      ).catch((e) => {
        logger.warn('[trader/page] fetchSimilarTraders failed', {
          source: servingResolved.source,
          error: String(e),
        })
        return []
      })
    ).map((st) => ({
      handle: st.handle || st.traderKey,
      id: st.traderKey,
      followers: st.followers ?? undefined,
      avatar_url: st.avatarUrl ?? undefined,
      source: st.platform,
      roi_90d: st.roi ?? undefined,
      arena_score: st.arenaScore ?? undefined,
    }))

    const servingCanonicalUrl = `${BASE_URL}${traderCanonicalPath({
      // Same inputs as generateMetadata's canonical, so the JSON-LD url and the
      // canonical tag never differ.
      sourceTraderId: servingResolved.exchangeTraderId,
      source: publicSource,
    })}`
    const servingJsonLd = generateTraderProfilePageSchema({
      url: servingCanonicalUrl,
      handle: publicTraderName(
        servingTraderData.handle,
        publicSource,
        servingResolved.exchangeTraderId
      ),
      id: servingResolved.exchangeTraderId,
      bio: undefined,
      avatarUrl: servingTraderData.avatar_url ?? undefined,
      source: publicSource,
      roi90d: servingTraderData.roi ?? undefined,
      winRate: servingTraderData.win_rate ?? undefined,
    })
    const servingBreadcrumb = generateBreadcrumbSchema([
      { name: 'Arena', url: BASE_URL },
      // 榜单在首页；/rankings 是 308 重定向。
      { name: 'Rankings', url: `${BASE_URL}/` },
      {
        name: publicTraderName(
          servingTraderData.handle,
          publicSource,
          servingResolved.exchangeTraderId
        ),
        url: servingCanonicalUrl,
      },
    ])

    // Server-rendered summary: the numbers already resolved above, as real HTML
    // (see TraderServerSummary). The Arena Score shown is the one for the same
    // window as the headline ROI/PnL, never a different period's.
    const { t, lang } = await getServerTranslation()
    const summaryWindow = servingTraderData.headline_window ?? '90d'
    const summarySeason = summaryWindow.toUpperCase()
    const summaryRow = servingScores.find((row) => row.season_id === summarySeason)
    const servingSummary = (
      <TraderServerSummary
        name={publicTraderName(
          servingTraderData.handle,
          publicSource,
          servingResolved.exchangeTraderId
        )}
        exchange={EXCHANGE_DISPLAY[publicSource] || publicSource}
        windowLabel={t(SUMMARY_WINDOW_KEY[summaryWindow])}
        metrics={{
          rank: servingTraderData.rank,
          rankBoard: servingTraderData.rank_board ?? null,
          // Withheld when the account is idle in this window, or when the
          // ranking read failed and that is not known.
          arenaScore: displayScoreState === 'scored' ? summaryRow?.arena_score : null,
          roi: servingTraderData.roi,
          // #1033: set by the public overlay, only next to a published ROI.
          roiBasis: typeof best?.extras.roi_basis === 'string' ? best.extras.roi_basis : null,
          pnl: servingTraderData.pnl,
          pnlCurrency: servingTraderData.pnl_currency,
          winRate: servingTraderData.win_rate,
          winRateBasis: bestWinRateBasis,
          maxDrawdown: servingTraderData.max_drawdown,
        }}
        similar={toSummarySimilar(serverSimilarTraders)}
        t={t}
        language={lang}
        // Board capture time of the headline entry (not Arena's re-score time).
        dataAsOf={best?.provenance?.asOf ?? null}
        idleWindow={displayScoreState === 'idle'}
      />
    )

    // servingFirstScreen is now ALWAYS non-null for serving sources (synthesized
    // above on timeout), so the client stays in serving mode and never falls back
    // to the legacy 404 path.
    return (
      <>
        <JsonLd data={servingJsonLd} />
        <JsonLd data={servingBreadcrumb} />
        <ErrorBoundary pageType="trader-profile">
          <TraderProfileClient
            data={servingTraderData}
            serverTraderData={null}
            claimedUser={null}
            claimedTraderIdentity={
              userHandle
                ? {
                    source: servingResolved.source,
                    traderId: servingResolved.exchangeTraderId,
                    userHandle,
                  }
                : null
            }
            dataMode="serving"
            servingFirstScreen={firstScreen}
            servingCapability={capabilities[servingResolved.source] ?? null}
            serverSimilarTraders={serverSimilarTraders}
            servingScores={servingScores}
            serverSummary={servingSummary}
          />
        </ErrorBoundary>
      </>
    )
  }

  // Do NOT call notFound() here: this page renders inside the loading.tsx
  // boundary, after the shell has been sent with HTTP 200, so a thrown
  // notFound() is resolved only in the browser (React error #419) and adds a
  // conflicting robots meta. Render the not-found view in place instead;
  // generateMetadata marks the same handles noindex via isMissingTrader.
  if (resolved === LOOKUP_UNAVAILABLE) return null
  if (!resolved || isRetiredSource(resolved.platform)) {
    return identity.missing ? <TraderNotFound /> : null
  }

  // Phase 2: Fetch trader detail. The rank-bearing projection reads the current
  // public cohort; claim ownership is looked up in parallel by the resolved
  // composite identity.
  const claimedUserProfile = null

  const [detailResult, userHandle] = await Promise.all([
    getCurrentPublicTraderDetail(resolved.platform, resolved.traderKey).catch((err) => {
      // Log real fetch failures so they aren't silently masked as "no data".
      logger.error(
        '[trader/page] getCurrentPublicTraderDetail unexpected error:',
        err instanceof Error ? err.message : err
      )
      return null
    }),
    findUserHandleByTraderFresh(resolved.platform, resolved.traderKey),
  ])

  const serverTraderData = detailResult ? toTraderPageData(detailResult) : null

  // Build UnregisteredTraderData for initial render
  const platformDead = isDeadPlatform(resolved.platform)
  const verifiedKeys = await getVerifiedTraderKeys(getReadReplica())
  const traderData: UnregisteredTraderData = {
    handle: resolved.handle || decodedHandle,
    avatar_url: resolved.avatarUrl,
    source: resolved.platform,
    source_trader_id: resolved.traderKey,
    is_platform_dead: platformDead || undefined,
    is_verified_data: verifiedKeys.has(verifiedTraderKey(resolved.platform, resolved.traderKey)),
    // Pull basic scores from serverTraderData if available
    ...(serverTraderData?.performance
      ? {
          // No headline_window = the header labels these 90D: 90D values only.
          // `performance.pnl / win_rate / max_drawdown` (and the unsuffixed
          // score) are the primary period's row (90D → 30D → 7D fallback), so a
          // 30D/7D-only trader shows "—" for all of them, never a shorter
          // window's value under the 90D label (P1-3, #847). The PnL currency
          // travels only with a real 90D PnL (#802).
          ...ninetyDayHeadline(serverTraderData.performance as Record<string, unknown>),
          // toTraderPageData puts the sealed-cohort rank at the top level; the
          // performance object has no `rank` key, so reading it there left the
          // header rank badge permanently empty for these traders.
          rank: (serverTraderData.rank as number | null | undefined) ?? null,
          rankBoard: (serverTraderData.rank_board as string | null | undefined) ?? null,
          profitability_score: (serverTraderData.performance as Record<string, unknown>)
            .profitability_score as number | null,
          risk_control_score: (serverTraderData.performance as Record<string, unknown>)
            .risk_control_score as number | null,
          execution_score: (serverTraderData.performance as Record<string, unknown>)
            .execution_score as number | null,
          sortino_ratio: (serverTraderData.performance as Record<string, unknown>).sortinoRatio as
            | number
            | null,
          calmar_ratio: (serverTraderData.performance as Record<string, unknown>).calmarRatio as
            | number
            | null,
          profit_factor: (serverTraderData.performance as Record<string, unknown>).profitFactor as
            | number
            | null,
        }
      : {}),
  }

  // JSON-LD structured data — use centralized schema generator
  const legacyCanonicalUrl = `${BASE_URL}${traderCanonicalPath({
    sourceTraderId: resolved.traderKey,
    source: resolved.platform,
  })}`
  const traderSchemaInput: TraderSchemaInput = {
    url: legacyCanonicalUrl,
    handle: publicTraderName(traderData.handle, resolved.platform, resolved.traderKey),
    id: traderData.source_trader_id ?? decodedHandle,
    bio: undefined,
    avatarUrl: traderData.avatar_url ?? undefined,
    source: resolved.platform,
    roi90d: traderData.roi ?? undefined,
    winRate: traderData.win_rate ?? undefined,
    arenaScore: traderData.arena_score ?? undefined,
  }
  const jsonLd = generateTraderProfilePageSchema(traderSchemaInput)
  const breadcrumbJsonLd = generateBreadcrumbSchema([
    { name: 'Arena', url: BASE_URL },
    { name: 'Rankings', url: `${BASE_URL}/` },
    {
      name: publicTraderName(traderData.handle, resolved.platform, resolved.traderKey),
      url: legacyCanonicalUrl,
    },
  ])

  // Legacy header values are 90D-only (see traderData above). In an idle 90D
  // window the account is ranked but unscored: no score, no breakdown, no
  // similar traders. When the ranking read failed the state is unknown and the
  // score is withheld as well. Same request-cached read the metadata used.
  const legacyIdleWindows = await getIdleWindows(resolved.platform, resolved.traderKey)
  const legacyScoreState = scoreDisplayState(legacyIdleWindows, '90D')
  const legacyIdle90d = legacyScoreState === 'idle'
  traderData.idle_windows = legacyIdleWindows
  // The detail payload is what the client header and Overview tab read, so it
  // is stripped too — emptying `traderData` alone left the placeholder score,
  // the breakdown and the similar traders on screen.
  const legacyDetail =
    serverTraderData && legacyScoreState !== 'scored'
      ? {
          ...serverTraderData,
          performance: withoutScores(
            serverTraderData.performance as Record<string, unknown> | null | undefined
          ),
          ...(legacyIdle90d ? { similarTraders: [] } : {}),
        }
      : serverTraderData
  if (legacyScoreState !== 'scored') {
    traderData.arena_score = null
    traderData.profitability_score = null
    traderData.risk_control_score = null
    traderData.execution_score = null
  }
  const { t, lang } = await getServerTranslation()
  const legacySummary = (
    <TraderServerSummary
      name={publicTraderName(traderData.handle, resolved.platform, resolved.traderKey)}
      exchange={EXCHANGE_DISPLAY[resolved.platform] || resolved.platform}
      windowLabel={t(SUMMARY_WINDOW_KEY['90d'])}
      metrics={{
        rank: traderData.rank,
        arenaScore: traderData.arena_score,
        roi: traderData.roi,
        pnl: traderData.pnl,
        pnlCurrency: traderData.pnl_currency,
        winRate: traderData.win_rate,
        maxDrawdown: traderData.max_drawdown,
      }}
      similar={legacyIdle90d ? [] : toSummarySimilar(serverTraderData?.similarTraders ?? [])}
      t={t}
      language={lang}
      idleWindow={legacyIdle90d}
    />
  )

  return (
    <>
      <JsonLd data={jsonLd} />
      <JsonLd data={breadcrumbJsonLd} />
      <ErrorBoundary pageType="trader-profile">
        <TraderProfileClient
          data={traderData}
          serverTraderData={
            legacyDetail as import('@/app/(app)/u/[handle]/components/types').TraderPageData | null
          }
          claimedUser={claimedUserProfile}
          serverSummary={legacySummary}
          claimedTraderIdentity={
            userHandle
              ? {
                  source: resolved.platform,
                  traderId: resolved.traderKey,
                  userHandle,
                }
              : null
          }
        />
      </ErrorBoundary>
    </>
  )
}
