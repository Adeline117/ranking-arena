import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { cookies } from 'next/headers'
import { checkRateLimit, RateLimitPresets } from '@/lib/utils/rate-limit'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { issueSiweNonce, SIWE_NONCE_TTL_SECONDS } from '@/lib/auth/siwe-nonce'
import logger from '@/lib/logger'

/**
 * GET /api/auth/siwe/nonce
 *
 * Generates a random nonce for SIWE (Sign-In with Ethereum), records it
 * server-side (public.siwe_nonces, single use, five minutes) and binds it to
 * this browser with an httpOnly cookie. The server record is the authority:
 * verify/link consume it exactly once (#1255).
 */
export async function GET(request: NextRequest) {
  try {
    const rateLimitResponse = await checkRateLimit(request, RateLimitPresets.auth)
    if (rateLimitResponse) return rateLimitResponse
    const nonce = randomBytes(32).toString('hex')

    if (!(await issueSiweNonce(getSupabaseAdmin(), nonce))) {
      return NextResponse.json({ error: 'Failed to generate nonce' }, { status: 503 })
    }

    const cookieStore = await cookies()
    cookieStore.set('siwe-nonce', nonce, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: SIWE_NONCE_TTL_SECONDS,
      path: '/',
    })

    return NextResponse.json({ nonce })
  } catch (error) {
    logger.error('[siwe/nonce] Error:', error)
    return NextResponse.json({ error: 'Failed to generate nonce' }, { status: 500 })
  }
}
