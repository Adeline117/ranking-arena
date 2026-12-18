/**
 * GET /api/traders/claim/status?trader_id=xxx&source=binance
 *
 * Check if a specific trader has been claimed/verified.
 * Public endpoint (no auth required) - used to show verified badge on profiles.
 */

import { NextRequest, NextResponse } from 'next/server'
import { claimFeatureGuard } from '@/lib/features'
import { getSupabaseAdmin, success, handleError, checkRateLimit, RateLimitPresets } from '@/lib/api'
import { resolveSourceNameForms } from '@/lib/sources/public-source-name'
import { isDexWalletPlatform } from '@/lib/constants/wallet-platforms'
import { canonicalizeWalletIdentity } from '@/lib/validators/wallet-identity'

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  response.headers.set('CDN-Cache-Control', 'no-store')
  response.headers.set('Vercel-CDN-Cache-Control', 'no-store')
  response.headers.set('Pragma', 'no-cache')
  return response
}

export async function GET(request: NextRequest) {
  const guard = claimFeatureGuard()
  if (guard) return guard

  const rateLimitResponse = await checkRateLimit(request, RateLimitPresets.read)
  if (rateLimitResponse) return noStore(rateLimitResponse)

  try {
    const { searchParams } = new URL(request.url)
    const traderId = searchParams.get('trader_id')
    const source = searchParams.get('source')

    if (!traderId || !source) {
      return noStore(success({ is_verified: false }))
    }

    // Claims on wallet sources are stored under the canonical (lowercase)
    // address, the same rule /api/traders/claim applies. A malformed address
    // cannot have been claimed.
    let lookupId = traderId
    if (isDexWalletPlatform(source)) {
      try {
        lookupId = canonicalizeWalletIdentity(traderId, source)
      } catch {
        return noStore(success({ trader_id: traderId, source, is_verified: false }))
      }
    }

    const supabase = getSupabaseAdmin()

    // The trader page asks with the registry slug (gate_futures); a claim made
    // from search is stored under the public name (gateio). Match every
    // spelling of the board, and fail closed if that is ambiguous.
    const { forms } = await resolveSourceNameForms(supabase, source)
    const { data: matches, error: verifiedError } = await supabase
      .from('verified_traders')
      .select(
        'id, user_id, display_name, bio, avatar_url, twitter_url, telegram_url, discord_url, website_url'
      )
      .eq('trader_id', lookupId)
      .in('source', forms)
      .limit(2)

    if (verifiedError) throw verifiedError
    const verified = matches?.length === 1 ? matches[0] : null

    if (!verified) {
      return noStore(success({ trader_id: traderId, source, is_verified: false }))
    }

    return noStore(
      success({
        trader_id: traderId,
        source,
        is_verified: true,
        owner_id: verified.user_id,
        profile: {
          display_name: verified.display_name,
          bio: verified.bio,
          avatar_url: verified.avatar_url,
          twitter_url: verified.twitter_url,
          telegram_url: verified.telegram_url,
          discord_url: verified.discord_url,
          website_url: verified.website_url,
        },
      })
    )
  } catch (error: unknown) {
    return noStore(handleError(error, 'claim status GET'))
  }
}
