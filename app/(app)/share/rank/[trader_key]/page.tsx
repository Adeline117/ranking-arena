/**
 * /share/rank/[trader_key] -- share URL that redirects to the trader detail page
 *
 * Resolves trader_key to its source + source_trader_id and redirects to
 * /trader/<source_trader_id>?platform=<source>. A key that does not resolve,
 * or a trader that is not on the public leaderboard in the requested window,
 * is a 404: there is no rank card to share for it.
 *
 * Bot crawlers (X/Twitter) see the OG meta tags in generateMetadata before
 * the redirect happens, so social cards still work even during redirect.
 *
 * Every figure in the metadata comes from the published row
 * (lib/data/trader/share-rank.ts). The page reads only `platform` and `window`
 * from the URL, and hands the image route the same three things: trader,
 * source and window.
 */

import type { Metadata } from 'next'
import { redirect, notFound } from 'next/navigation'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { getVerifiedTraderKeys, verifiedTraderKey } from '@/lib/data/verified-traders'
import { createOgVerificationProof } from '@/lib/utils/og-verification-proof'
import { BASE_URL } from '@/lib/constants/urls'
import { traderProfilePath } from '@/lib/seo/trader-url'
import {
  DEFAULT_SHARE_RANK_WINDOW,
  parseShareRankWindow,
  readPublishedShareRank,
  type PublishedShareRank,
  type PublishedShareRankResult,
} from '@/lib/data/trader/share-rank'

export const revalidate = 300

interface Props {
  params: Promise<{ trader_key: string }>
  searchParams: Promise<{ platform?: string; window?: string }>
}

function traderDetailPath(card: PublishedShareRank): string {
  return traderProfilePath(card.sourceTraderId, card.source)
}

/**
 * A window that is not 7D/30D/90D reads the default period, as this page
 * always did for hand-typed links; the image route rejects it instead.
 */
function resolveTraderForShare(
  traderKey: string,
  platform: string | undefined,
  windowParam: string | undefined
): Promise<PublishedShareRankResult> {
  return readPublishedShareRank(getSupabaseAdmin(), {
    traderKey,
    platform,
    window: parseShareRankWindow(windowParam) ?? DEFAULT_SHARE_RANK_WINDOW,
  })
}

/**
 * Short-lived HMAC proof for the image route's Verified mark, minted only for
 * an active read-only exchange authorization of this exact account.
 */
async function verifiedDataProof(card: PublishedShareRank): Promise<string | null> {
  const verifiedKeys = await getVerifiedTraderKeys(getSupabaseAdmin())
  if (!verifiedKeys.has(verifiedTraderKey(card.source, card.sourceTraderId))) return null
  return createOgVerificationProof(card.source, card.sourceTraderId)
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { trader_key } = await params
  if (trader_key.length > 300) return { title: 'Not Found' }
  const { platform, window: windowParam } = await searchParams
  const decoded = decodeURIComponent(trader_key)

  const result = await resolveTraderForShare(decoded, platform, windowParam)
  // No published row, no card: the metadata names no trader, no figure and no
  // image built from the URL. The page itself answers 404 (or an error).
  if (result.status !== 'found') return { title: 'Not Found' }
  const card = result.card

  const name = card.name
  const roiStr = card.roi != null ? `${card.roi >= 0 ? '+' : ''}${card.roi.toFixed(1)}% ROI` : null
  const rankStr = card.rank != null ? `Ranked ${card.rank}` : null
  // No same-seal count authority is available on this path, so no "Top X%".
  const parts = [rankStr, roiStr].filter(Boolean)

  const title = `${name} Rank Card`
  // `rank` is a GLOBAL cross-exchange position, so frame it as such — not
  // "on {platform}" (which falsely implied a per-exchange ranking).
  const description = card.idle
    ? `${name} had no trading in this ranking period on Arena`
    : parts.length
      ? card.rankBoard === 'usdx'
        ? `${parts.join(' | ')} on the Arena USDx board`
        : `${parts.join(' | ')} across all tracked exchanges on Arena`
      : `${name}'s trading performance card on Arena`

  // The image route reads the figures itself; the URL only says whose card.
  const ogParams = new URLSearchParams({
    handle: card.sourceTraderId,
    platform: card.source,
    window: card.window,
  })
  const proof = await verifiedDataProof(card)
  if (proof) ogParams.set('verification', proof)

  const ogImageUrl = `${BASE_URL}/api/og/rank?${ogParams}`
  const pageUrl = `${BASE_URL}${traderDetailPath(card)}`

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
  const { platform, window: windowParam } = await searchParams
  const decoded = decodeURIComponent(trader_key)

  const result = await resolveTraderForShare(decoded, platform, windowParam)
  // A failed lookup has no answer: surface an error, never a cacheable 404.
  if (result.status === 'unavailable') throw new Error('share/rank: trader lookup unavailable')
  if (result.status !== 'found') notFound()

  redirect(traderDetailPath(result.card))
}
