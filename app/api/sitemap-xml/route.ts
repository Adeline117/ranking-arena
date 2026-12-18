/**
 * Sitemap API Route — serves sitemap index + shard XML
 *
 * This is the ONLY sitemap implementation (robots.txt points here and
 * /sitemap.xml rewrites here). app/sitemap.ts was deleted: it served a second,
 * diverging URL set under /sitemap/*.xml with looser audience filters.
 *
 * Why not app/sitemap.ts? Next.js metadata sitemap routes pre-render at
 * build time and cache the result. At build time, Supabase env vars are
 * placeholders, so all DB queries fail and sitemaps come back empty.
 * Neither force-dynamic nor revalidate fixed this reliably.
 *
 * This API route runs at request time with real env vars, guaranteed.
 *
 * Routes:
 *   GET /api/sitemap           → sitemap index XML
 *   GET /api/sitemap?shard=0   → static pages
 *   GET /api/sitemap?shard=1-N → trader pages (5000 per shard)
 *   GET /api/sitemap?shard=999 → posts, groups, user profiles
 */

import {
  hasPublicProfileSubstance,
  type ProfileSubstanceFields,
} from '@/lib/profile/public-substance'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { filterByTraderLifecycle } from '@/lib/data/trader-lifecycle'
import { parseWatermarkRows, watermarkBySource } from '@/lib/rankings/source-watermark'
import { TOP_EXCHANGE_SLUGS } from '@/lib/constants/exchange-slugs'
import { resolveExchangeSlug } from '@/lib/constants/exchanges'
import { traderCanonicalPath } from '@/lib/seo/trader-url'
import { ARTICLES } from '@/app/(app)/learn/articles'
import { ARENA_BOT_AUTHOR_ID } from '@/lib/data/arena-bot-publication-policy'
import { readPublishedActiveRankCounts } from '@/lib/rankings/published-source-counts'
import { DISCOVERABLE_GROUP_VISIBILITIES } from '@/lib/groups/discoverable'
import { publicCountCohort } from '@/lib/rankings/public-cohort'
import { isBanned } from '@/lib/moderation/ban-state'
import { features } from '@/lib/features'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const BASE_URL = 'https://www.arenafi.org'
const TRADERS_PER_SHARD = 5000
// This security-barrier view is the sole authority for search-engine-visible
// ranked traders. Keep the ungenerated relation isolated here until database
// types are regenerated; never fall back to the wider raw rank table.
const PUBLIC_RANKED_LEADERBOARD = 'public_ranked_leaderboard' as const

const CACHEABLE_SITEMAP_HEADERS = {
  'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
} as const

const STATEFUL_SITEMAP_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
} as const

type SitemapProfileState = {
  id?: string | null
  handle?: string | null
  updated_at?: string | null
  deleted_at?: string | null
  banned_at?: string | null
  is_banned?: boolean | null
  ban_expires_at?: string | null
}

type PublicSitemapTrader = {
  sourceTraderId: string
  source: string
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function asPublicSitemapTrader(row: unknown): PublicSitemapTrader | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null
  const record = row as Record<string, unknown>
  const rank = record.rank
  const source = record.source
  const sourceTraderId = record.source_trader_id

  // The view itself enforces full/non-estimated/source-fresh membership. This
  // boundary check is only a fail-closed defense against a malformed response
  // from a proxy or rolling schema deployment.
  if (
    typeof rank !== 'number' ||
    !Number.isSafeInteger(rank) ||
    rank <= 0 ||
    !isNonEmptyString(source) ||
    !isNonEmptyString(sourceTraderId)
  ) {
    return null
  }

  return { sourceTraderId, source }
}

export function isSitemapProfileActive(profile: SitemapProfileState, now = Date.now()): boolean {
  if (profile.deleted_at) return false
  return !isBanned(
    {
      banned_at: profile.banned_at ?? null,
      is_banned: profile.is_banned,
      ban_expires_at: profile.ban_expires_at ?? null,
    },
    now
  )
}

export function hasSitemapProfileSubstance(
  profile: ProfileSubstanceFields & { id: string },
  listedPostAuthorIds: ReadonlySet<string>
): boolean {
  return hasPublicProfileSubstance(profile, listedPostAuthorIds.has(profile.id))
}

function xmlResponse(
  xml: string,
  cacheHeaders: Record<string, string> = CACHEABLE_SITEMAP_HEADERS
): NextResponse {
  return new NextResponse(xml, {
    headers: {
      'Content-Type': 'application/xml',
      ...cacheHeaders,
    },
  })
}

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

export async function GET(request: NextRequest) {
  const shard = request.nextUrl.searchParams.get('shard')

  // No shard param → return sitemap index
  if (shard === null) {
    const traderCount = await getTraderCount()
    // An unavailable/invalid public count is unknown, not evidence for a
    // synthetic trader shard. Keep the static and stateful sitemap entries
    // discoverable while failing the ranked-trader branch closed.
    const shardCount = traderCount > 0 ? Math.ceil(traderCount / TRADERS_PER_SHARD) : 0
    const shards = [0, ...Array.from({ length: shardCount }, (_, i) => i + 1), 999]
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${shards.map((id) => `  <sitemap><loc>${BASE_URL}/api/sitemap-xml?shard=${id}</loc></sitemap>`).join('\n')}
</sitemapindex>`
    return xmlResponse(xml)
  }

  const shardId = Number(shard)

  // Shard 0: static pages (one count read, for the exchange landing pages)
  if (shardId === 0) {
    const exchangeSlugs = await listedExchangeSlugs()
    const urls = [
      { url: '/', priority: 1, freq: 'hourly' },
      // /hot and /groups answer 404 while social is off, so they are not listed.
      ...(features.social ? [{ url: '/hot', priority: 0.9, freq: 'hourly' }] : []),
      { url: '/market', priority: 0.8, freq: 'hourly' },
      ...(features.social ? [{ url: '/groups', priority: 0.8, freq: 'daily' }] : []),
      { url: '/pricing', priority: 0.7, freq: 'monthly' },
      { url: '/methodology', priority: 0.7, freq: 'monthly' },
      { url: '/learn', priority: 0.75, freq: 'weekly' },
      { url: '/compare', priority: 0.6, freq: 'weekly' },
      // /claim answers 404 while claim is off, so it is not listed.
      ...(features.claim ? [{ url: '/claim', priority: 0.6, freq: 'monthly' }] : []),
      { url: '/about', priority: 0.4, freq: 'monthly' },
      { url: '/help', priority: 0.5, freq: 'monthly' },
      { url: '/privacy', priority: 0.2, freq: 'yearly' },
      { url: '/terms', priority: 0.2, freq: 'yearly' },
      // Rankings subpages that were previously missing from the sitemap.
      // '/rankings' is a 308 → '/' (next.config.ts); list only canonical URLs.
      { url: '/rankings/exchanges', priority: 0.7, freq: 'daily' },
      { url: '/rankings/weekly', priority: 0.7, freq: 'daily' },
      // High-SEO exchange landing pages ("binance leaderboard" etc.) — one per
      // prerendered slug, previously absent from the sitemap entirely.
      ...exchangeSlugs.map((slug) => ({
        url: `/exchange/${slug}`,
        priority: 0.75,
        freq: 'daily' as const,
      })),
      // Individual learn articles (only the /learn index was listed before).
      ...ARTICLES.map((a) => ({
        url: `/learn/${a.slug}`,
        priority: 0.6,
        freq: 'weekly' as const,
      })),
    ]
    return xmlResponse(
      urlsetXml(
        urls.map((u) => ({
          loc: `${BASE_URL}${u.url}`,
          // 不写 lastmod：请求时刻不是这些页面的修改时间，每次都变的 lastmod
          // 会让搜索引擎不再信任整站的 lastmod（交易员分片用的是真实来源水位）。
          changefreq: u.freq,
          priority: u.priority,
        }))
      )
    )
  }

  // Shard 999: posts, groups, user profiles
  if (shardId === 999) {
    const supabase = getSupabase()
    // Social off: post and group pages answer 404, so neither table is read
    // and no /post/ or /groups/ URL is emitted. User profiles stay listed.
    const socialOff = { data: null, error: null }
    const [postCandidates, groups, userCandidates] = await Promise.all([
      !features.social
        ? socialOff
        : supabase
            .from('posts')
            .select('id, updated_at, author_id')
            .eq('status', 'active')
            .eq('visibility', 'public')
            .is('deleted_at', null)
            .is('group_id', null)
            .is('original_post_id', null)
            // This route uses service credentials, so it must not rely on RLS to
            // keep unreleased legacy bot URLs out of a public sitemap.
            .neq('author_id', ARENA_BOT_AUTHOR_ID)
            // Live counter, then recency. The `hot_score` column is no longer written.
            .order('like_count', { ascending: false, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(1000),
      !features.social
        ? socialOff
        : supabase
            .from('groups')
            .select('id, created_at')
            .is('dissolved_at', null)
            .in('visibility', [...DISCOVERABLE_GROUP_VISIBILITIES])
            .order('member_count', { ascending: false })
            .limit(500),
      fetchUserProfileCandidates(supabase),
    ])
    // A failed candidate query only drops that resource type from this shard,
    // but it must be visible: a silent empty list looks like "no content".
    for (const [label, result] of [
      ['posts', postCandidates],
      ['groups', groups],
      ['user profiles', userCandidates],
    ] as const) {
      if (result.error) console.error(`[sitemap] ${label} query failed:`, result.error.message)
    }
    const authorIds = [
      ...new Set(
        (postCandidates.data ?? [])
          .map((post) => post.author_id)
          .filter((authorId): authorId is string => typeof authorId === 'string')
      ),
    ]
    const authorProfiles =
      authorIds.length > 0
        ? await supabase
            .from('user_profiles')
            .select('id, deleted_at, banned_at, is_banned, ban_expires_at')
            .in('id', authorIds)
        : { data: [], error: null }
    const profileNow = Date.now()
    if (authorProfiles.error) {
      console.error('[sitemap] post author profiles query failed:', authorProfiles.error.message)
    }
    const activeAuthorIds = authorProfiles.error
      ? new Set<string>()
      : new Set(
          (authorProfiles.data ?? [])
            .filter((profile) => isSitemapProfileActive(profile, profileNow))
            .map((profile) => profile.id)
            .filter((authorId): authorId is string => typeof authorId === 'string')
        )
    const posts = (postCandidates.data ?? [])
      .filter((post) => activeAuthorIds.has(post.author_id))
      .slice(0, 500)
    const listedPostAuthorIds = new Set(posts.map((post) => post.author_id))
    const users = (userCandidates.data ?? [])
      .filter((profile) => isSitemapProfileActive(profile, profileNow))
      .filter((profile) => hasSitemapProfileSubstance(profile, listedPostAuthorIds))
      .slice(0, 5000)
    const entries = [
      ...posts.map((p) => ({
        loc: `${BASE_URL}/post/${p.id}`,
        lastmod: p.updated_at,
        changefreq: 'weekly',
        priority: 0.6,
      })),
      ...(groups.data || []).map((g) => ({
        loc: `${BASE_URL}/groups/${g.id}`,
        lastmod: g.created_at,
        changefreq: 'daily',
        priority: 0.7,
      })),
      ...users.flatMap((u) =>
        u.handle
          ? [
              {
                loc: `${BASE_URL}/u/${encodeURIComponent(u.handle)}`,
                lastmod: u.updated_at ?? undefined,
                changefreq: 'weekly',
                priority: 0.5,
              },
            ]
          : []
      ),
    ]
    // This shard contains mutable public resources. Never let a shared cache
    // keep a dissolved/private/deleted URL discoverable after the database has
    // revoked it; static and trader-only shards retain their long-lived cache.
    return xmlResponse(urlsetXml(entries), STATEFUL_SITEMAP_NO_STORE_HEADERS)
  }

  // Shard 1..N: trader pages
  const supabase = getSupabase()
  const offset = (shardId - 1) * TRADERS_PER_SHARD
  // The public cohort view applies its membership proof before this season
  // predicate and range. Keep all caller clauses in this one SQL builder; do
  // not fetch an arbitrary raw page and attempt to filter it after pagination.
  // PostgREST caps every response at its max-rows (1000 in production), so a
  // single 5000-row range silently returned only the first 1000 of each shard
  // and left ranks 1001-5000 out of the sitemap (found live 2026-11-28). Page
  // inside the shard, advancing by the rows actually returned, so the result
  // does not depend on what the cap is.
  const shardEnd = offset + TRADERS_PER_SHARD - 1
  const data: unknown[] = []
  let error: { message: string } | null = null
  for (let start = offset; start <= shardEnd; ) {
    // COUNT cohort (ranked, not idle): accounts with no trading in the window
    // have a near-empty profile; they stay reachable but are not offered to
    // crawlers (the page is noindex too).
    const page = (await publicCountCohort(
      supabase
        .from(PUBLIC_RANKED_LEADERBOARD)
        .select('source_trader_id, source, rank')
        .eq('season_id', '90D')
    )
      .order('rank', { ascending: true, nullsFirst: false })
      .order('source', { ascending: true, nullsFirst: false })
      .order('source_trader_id', { ascending: true, nullsFirst: false })
      .range(start, shardEnd)) as {
      data: unknown[] | null
      error: { message: string } | null
    }
    if (page.error) {
      error = page.error
      break
    }
    const rows = page.data ?? []
    if (rows.length === 0) break
    data.push(...rows)
    start += rows.length
  }

  if (error) {
    console.error('[sitemap] public ranked cohort query failed:', error.message)
    return xmlResponse(urlsetXml([]))
  }

  const traders = data.map(asPublicSitemapTrader)
  // Do not remove an invalid row and pull a later account into this fixed
  // shard: that would make the next shard a false continuation. Search
  // engines receive no trader URLs until the serving cohort is trustworthy.
  if (traders.some((trader) => trader === null)) {
    console.error('[sitemap] public ranked cohort returned a malformed row')
    return xmlResponse(urlsetXml([]))
  }

  // lastmod = the 90D source watermark (when the exchange data was captured).
  // `computed_at` is only Arena's re-score time; an unknown watermark omits
  // lastmod instead of claiming the compute or request time.
  // Opt-in (TRADER_LIFECYCLE_FILTER=sitemap): leave stale-residue, dormant and
  // stopped-source identities out of this shard. Off by default: no query, the
  // shard is unchanged. Rows are only removed, never pulled from a later shard.
  const listedTraders = await filterByTraderLifecycle(
    supabase,
    'sitemap',
    traders as PublicSitemapTrader[],
    (trader) => ({ source: trader.source, source_trader_id: trader.sourceTraderId })
  )
  const shardSources = [
    ...new Set(listedTraders.flatMap((trader) => (trader ? [trader.source] : []))),
  ]
  let watermarks = new Map<string, string | null>()
  if (shardSources.length > 0) {
    try {
      const { data: watermarkData, error: watermarkError } = await supabase
        .from('leaderboard_source_freshness')
        .select('source, source_as_of')
        .eq('season_id', '90D')
        .in('source', shardSources)
      if (watermarkError) {
        console.error('[sitemap] source watermark query failed:', watermarkError.message)
      } else {
        watermarks = watermarkBySource(parseWatermarkRows(watermarkData), shardSources)
      }
    } catch (watermarkException) {
      console.error('[sitemap] source watermark query threw:', watermarkException)
    }
  }

  const seen = new Set<string>()
  const entries = listedTraders
    .filter((trader): trader is PublicSitemapTrader => {
      if (!trader) return false
      // The platform parameter is part of the canonical trader identity, so
      // same-handle accounts across exchanges must not collapse into one URL.
      const identity = `${trader.source}:${trader.sourceTraderId}`
      if (seen.has(identity)) return false
      seen.add(identity)
      return true
    })
    .map((trader) => ({
      // 与 trader 页 canonical 用同一个函数：站点地图只列规范网址。
      loc: `${BASE_URL}${traderCanonicalPath(trader)}`,
      // lastmod 只用来源水位;未知则省略,不伪造请求时刻或 computed_at。
      lastmod: watermarks.get(trader.source) ?? undefined,
      changefreq: 'daily',
      priority: 0.8,
    }))

  return xmlResponse(urlsetXml(entries))
}

const USER_PROFILE_CANDIDATE_LIMIT = 6000

/**
 * Profile candidates for the stateful shard. PostgREST caps one response at
 * max-rows (1000 in production), so a single `.limit(6000)` would silently stop
 * at 1000 profiles; page by a stable `id` order instead, advancing by the rows
 * actually returned. Any page error is returned as the result's error so the
 * caller logs it and lists no profile from a partial read.
 */
/**
 * Exchange landing pages to list (#1388). A page whose board is confirmed empty
 * is noindex, so listing it would contradict the page. The page shows the
 * first window with published traders (90D, else 30D, else 7D), so an exchange
 * is listed when any of the three windows has active ranked traders. If any of
 * the three reads fails or is unavailable, all are listed, as before: one
 * transient error must not drop pages from the sitemap.
 */
const EXCHANGE_COUNTS_DEADLINE_MS = 3_000

async function listedExchangeSlugs(): Promise<readonly string[]> {
  let perSeason: Array<Map<string, number> | null>
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const supabase = getSupabase()
    // A stalled read must not hold the static shard: past the deadline the
    // full list is used, as on any other failure.
    perSeason = await Promise.race([
      Promise.all(
        (['90D', '30D', '7D'] as const).map((season) =>
          readPublishedActiveRankCounts(supabase, season)
        )
      ),
      new Promise<Array<Map<string, number> | null>>((resolve) => {
        timer = setTimeout(() => {
          console.error('[sitemap] published source counts read timed out')
          resolve([null])
        }, EXCHANGE_COUNTS_DEADLINE_MS)
      }),
    ])
  } catch (err) {
    console.error('[sitemap] published source counts read threw:', err)
    return TOP_EXCHANGE_SLUGS
  } finally {
    if (timer) clearTimeout(timer)
  }
  if (perSeason.some((counts) => counts === null)) return TOP_EXCHANGE_SLUGS
  const seasons = perSeason as Array<Map<string, number>>
  return TOP_EXCHANGE_SLUGS.filter((slug) => {
    const source = resolveExchangeSlug(slug)
    return seasons.some((counts) => (counts.get(source) ?? 0) > 0)
  })
}

async function fetchUserProfileCandidates(supabase: ReturnType<typeof getSupabase>) {
  const data: Array<{
    id: string
    handle: string | null
    updated_at: string | null
    deleted_at: string | null
    banned_at: string | null
    is_banned: boolean | null
    ban_expires_at: string | null
    bio: string | null
    follower_count: number | null
    verified_trader_id: string | null
  }> = []
  while (data.length < USER_PROFILE_CANDIDATE_LIMIT) {
    const page = await supabase
      .from('user_profiles')
      .select(
        'id, handle, updated_at, deleted_at, banned_at, is_banned, ban_expires_at, bio, follower_count, verified_trader_id'
      )
      .not('handle', 'is', null)
      .order('id', { ascending: true })
      .range(data.length, USER_PROFILE_CANDIDATE_LIMIT - 1)
    if (page.error) return { data: null, error: page.error }
    const rows = page.data ?? []
    if (rows.length === 0) break
    data.push(...rows)
  }
  return { data, error: null }
}

async function getTraderCount(): Promise<number> {
  try {
    const supabase = getSupabase()
    // Sealed per-source counts (20261130122719): active = published - idle,
    // the shards' own predicate, without counting the view row by row.
    const sealed = await readPublishedActiveRankCounts(supabase, '90D')
    if (sealed) {
      const total = [...sealed.values()].reduce((sum, count) => sum + count, 0)
      return Number.isSafeInteger(total) && total > 0 ? total : 0
    }
    // Same predicate as the shard query, or the index would list empty shards.
    const { count, error } = (await publicCountCohort(
      supabase
        .from(PUBLIC_RANKED_LEADERBOARD)
        .select('id', { count: 'exact', head: true })
        .eq('season_id', '90D')
    )) as {
      count: number | null
      error: { message: string } | null
    }
    if (error) {
      console.error('[sitemap] public ranked cohort count failed:', error.message)
      return 0
    }
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 0
  } catch (error) {
    console.error(
      '[sitemap] public ranked cohort count exception:',
      error instanceof Error ? error.message : error
    )
    // A guessed shard count is not a public-ranking authority. Returning zero
    // fails closed and leaves static/stateful sitemap shards available.
    return 0
  }
}

function urlsetXml(
  entries: Array<{ loc: string; lastmod?: string; changefreq?: string; priority?: number }>
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries
  .map(
    (e) => `  <url>
    <loc>${e.loc}</loc>
${e.lastmod ? `    <lastmod>${e.lastmod}</lastmod>\n` : ''}${e.changefreq ? `    <changefreq>${e.changefreq}</changefreq>\n` : ''}${e.priority !== undefined ? `    <priority>${e.priority}</priority>\n` : ''}  </url>`
  )
  .join('\n')}
</urlset>`
}
