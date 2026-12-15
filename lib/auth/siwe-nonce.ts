import type { getSupabaseAdmin } from '@/lib/supabase/server'
import logger from '@/lib/logger'

/**
 * Server-side single-use SIWE nonces (#1255).
 *
 * The nonce route records every nonce in public.siwe_nonces (five-minute
 * lifetime). The verify and link routes consume it exactly once with
 * consume_siwe_nonce (DELETE ... RETURNING) before any account action. The
 * siwe-nonce cookie only binds the nonce to the browser; it is no longer the
 * authority, so a replayed signature with a hand-made cookie is refused.
 */

type AdminClient = ReturnType<typeof getSupabaseAdmin>

/** Same lifetime as public.siwe_nonces.expires_at and the cookie maxAge. */
export const SIWE_NONCE_TTL_SECONDS = 300

/** A signed message is accepted for at most this long after issuedAt. */
export const SIWE_MAX_MESSAGE_AGE_MS = 10 * 60_000

/** Tolerated client clock lead for issuedAt. */
const SIWE_MAX_CLOCK_SKEW_MS = 5 * 60_000

export async function issueSiweNonce(supabase: AdminClient, nonce: string): Promise<boolean> {
  const { error } = await supabase.rpc('issue_siwe_nonce', { p_nonce: nonce })
  if (error) {
    logger.error('[SIWE nonce] Failed to record nonce', { code: error.code })
    return false
  }
  return true
}

export type SiweNonceConsumption = 'consumed' | 'rejected' | 'unavailable'

/**
 * Atomically consumes a nonce. 'rejected' = never issued, already used or
 * expired; 'unavailable' = the store could not answer (fail closed).
 */
export async function consumeSiweNonce(
  supabase: AdminClient,
  nonce: string
): Promise<SiweNonceConsumption> {
  const { data, error } = await supabase.rpc('consume_siwe_nonce', { p_nonce: nonce })
  if (error) {
    logger.error('[SIWE nonce] Failed to consume nonce', { code: error.code })
    return 'unavailable'
  }
  return data === true ? 'consumed' : 'rejected'
}

/**
 * Message freshness on top of the single-use nonce: issuedAt is required and
 * must be within the last ten minutes (with bounded clock skew), and an
 * expirationTime, when present, must still be in the future.
 */
export function isSiweMessageFresh(
  fields: { issuedAt?: string; expirationTime?: string },
  now: number = Date.now()
): boolean {
  const issuedAt = fields.issuedAt ? Date.parse(fields.issuedAt) : NaN
  if (!Number.isFinite(issuedAt)) return false
  if (issuedAt < now - SIWE_MAX_MESSAGE_AGE_MS) return false
  if (issuedAt > now + SIWE_MAX_CLOCK_SKEW_MS) return false
  if (fields.expirationTime !== undefined) {
    const expiresAt = Date.parse(fields.expirationTime)
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return false
  }
  return true
}
