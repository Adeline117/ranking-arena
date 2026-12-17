/**
 * Wallet Signature Verification Service
 *
 * Extracted from /api/traders/claim/verify-wallet to allow direct
 * in-process verification without HTTP self-fetch.
 *
 * V1 supports the two EVM leaderboard sources where the public trader
 * identity is the signed wallet address: Hyperliquid and GMX.
 */

import { verifyMessage } from 'viem'
import { createHash, randomBytes } from 'node:crypto'
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import { isDexWalletPlatform } from '@/lib/constants/wallet-platforms'
import { logger } from '@/lib/logger'
import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import type { Database } from '@/lib/supabase/database.types'
import { canonicalizeWalletIdentity, walletIdentitiesMatch } from '@/lib/validators/wallet-identity'

const CHALLENGE_TTL_SECONDS = 5 * 60
const CHALLENGE_DOMAIN = 'www.arenafi.org'
const CHALLENGE_TABLE = 'wallet_claim_challenges'

type ServiceSupabaseClient = SupabaseClient<Database>
type WalletClaimChallengeRow = Database['public']['Tables']['wallet_claim_challenges']['Row']

export interface WalletVerificationInput {
  wallet_address: string
  signature: string
  challenge_id: string
  platform: string
  trader_key?: string
}

export interface WalletClaimChallenge {
  challenge_id: string
  message: string
  expires_at: string
}

export interface WalletReplayReservation {
  consume: () => Promise<boolean>
  release: () => Promise<boolean>
}

/**
 * Typed audit fields accepted by submit_trader_claim_v2. These are not a
 * standalone cryptographic credential: the server creates them only after it
 * verifies the wallet signature and reserves the one-time challenge row.
 */
export interface WalletClaimChallengeAttestation {
  challenge_id: string
  challenge_issued_at: string
  verified_at: string
  message_sha256: string
  signature_sha256: string
}

export interface WalletVerificationResult {
  verified: boolean
  wallet_address: string
  chain: 'evm'
  message: string
  signed_message: string
  challenge_id: string
  challenge_attestation: WalletClaimChallengeAttestation
  reservation: WalletReplayReservation
}

interface StoredWalletClaimChallenge {
  version: 1
  userId: string
  source: string
  traderKey: string
  nonce: string
  domain: string
  issuedAt: number
  expiresAt: number
  message: string
}

function requireInputString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${field} must be a non-empty string`)
  }
  if (value.length > maxLength) {
    throw new Error(`${field} is too long`)
  }
  return value
}

function buildChallengeMessage(challenge: Omit<StoredWalletClaimChallenge, 'message'>): string {
  return [
    'Arena Trader Claim',
    `Domain: ${challenge.domain}`,
    `User ID: ${challenge.userId}`,
    `Source: ${challenge.source}`,
    `Trader ID: ${challenge.traderKey}`,
    `Nonce: ${challenge.nonce}`,
    `Issued At: ${new Date(challenge.issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(challenge.expiresAt).toISOString()}`,
  ].join('\n')
}

function challengeFromRow(row: WalletClaimChallengeRow | null): StoredWalletClaimChallenge | null {
  if (!row) return null
  const issuedAt = Date.parse(row.issued_at)
  const expiresAt = Date.parse(row.expires_at)
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)) return null

  const challenge: StoredWalletClaimChallenge = {
    version: 1,
    userId: row.user_id,
    source: row.source,
    traderKey: row.trader_key,
    nonce: row.nonce,
    domain: row.domain,
    issuedAt,
    expiresAt,
    message: row.message,
  }
  // The stored message must be exactly the one this server would issue for
  // the stored fields; anything else is treated as a missing challenge.
  if (
    challenge.domain !== CHALLENGE_DOMAIN ||
    challenge.expiresAt <= challenge.issuedAt ||
    challenge.expiresAt - challenge.issuedAt > CHALLENGE_TTL_SECONDS * 1000 ||
    buildChallengeMessage(challenge) !== challenge.message
  ) {
    return null
  }
  return challenge
}

function walletChallengeUnavailable(): Error {
  return Object.assign(
    new Error('Wallet claim verification is temporarily unavailable. Please try again later.'),
    {
      code: 'SERVICE_UNAVAILABLE' as const,
      statusCode: 503 as const,
      retryAfter: 30 as const,
    }
  )
}

/**
 * Log a challenge-store failure with its Postgres/PostgREST code (42P01 or
 * PGRST205 means the wallet_claim_challenges migration is not applied) and
 * return the fail-closed 503.
 */
function challengeStoreFailure(stage: string, error: PostgrestError): Error {
  logger.error(
    `[verify-wallet] Challenge store ${stage} failed`,
    {
      code: error.code,
      missingTable: error.code === '42P01' || error.code === 'PGRST205',
    },
    new Error(error.message)
  )
  return walletChallengeUnavailable()
}

/**
 * Issue one authenticated, server-authoritative message for a single user,
 * source, and canonical trader identity. Postgres (public.wallet_claim_challenges,
 * service role only) is the nonce authority; there is deliberately no
 * in-memory fallback because serverless instances cannot coordinate replay
 * protection.
 */
export async function createWalletClaimChallenge(
  supabase: ServiceSupabaseClient,
  userId: string,
  platform: string,
  traderKey: string
): Promise<WalletClaimChallenge> {
  const source = requireInputString(platform, 'platform', 100).trim().toLowerCase()
  if (!isDexWalletPlatform(source)) {
    throw new Error(`Platform ${source} does not support wallet signature verification`)
  }

  const canonicalTraderKey = canonicalizeWalletIdentity(
    requireInputString(traderKey, 'trader_key', 512),
    source
  )
  const canonicalUserId = requireInputString(userId, 'user_id', 128)

  // Housekeeping instead of a cron: drop this user's expired challenges. A
  // failure here only leaves dead rows behind, so it is logged, not fatal.
  const { error: cleanupError } = await supabase
    .from(CHALLENGE_TABLE)
    .delete()
    .eq('user_id', canonicalUserId)
    .lt('expires_at', new Date().toISOString())
  if (cleanupError) {
    logger.warn('[verify-wallet] Expired challenge cleanup failed', {
      code: cleanupError.code,
      message: cleanupError.message,
    })
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const issuedAt = Date.now()
    const expiresAt = issuedAt + CHALLENGE_TTL_SECONDS * 1000
    const nonce = randomBytes(32).toString('hex')
    const message = buildChallengeMessage({
      version: 1,
      userId: canonicalUserId,
      source,
      traderKey: canonicalTraderKey,
      nonce,
      domain: CHALLENGE_DOMAIN,
      issuedAt,
      expiresAt,
    })

    const { error } = await supabase.from(CHALLENGE_TABLE).insert({
      user_id: canonicalUserId,
      source,
      trader_key: canonicalTraderKey,
      nonce,
      domain: CHALLENGE_DOMAIN,
      message,
      issued_at: new Date(issuedAt).toISOString(),
      expires_at: new Date(expiresAt).toISOString(),
    })

    if (!error) {
      return {
        challenge_id: nonce,
        message,
        expires_at: new Date(expiresAt).toISOString(),
      }
    }
    // A nonce collision (unique violation) retries with a fresh nonce; any
    // other database error fails closed.
    if (error.code !== '23505') throw challengeStoreFailure('insert', error)
  }

  logger.error('[verify-wallet] Challenge issuance exhausted nonce retries', {})
  throw walletChallengeUnavailable()
}

async function reserveWalletClaimChallenge(
  supabase: ServiceSupabaseClient,
  userId: string,
  source: string,
  traderKey: string,
  challengeId: string
): Promise<{ challenge: StoredWalletClaimChallenge; reservation: WalletReplayReservation }> {
  if (!/^[a-f0-9]{64}$/.test(challengeId)) {
    throw new Error('A valid server-issued wallet challenge is required.')
  }

  const { data: row, error: lookupError } = await supabase
    .from(CHALLENGE_TABLE)
    .select('*')
    .eq('nonce', challengeId)
    .maybeSingle()
  if (lookupError) throw challengeStoreFailure('lookup', lookupError)

  const challenge = challengeFromRow(row)
  if (!challenge || challenge.nonce !== challengeId || challenge.expiresAt <= Date.now()) {
    throw new Error('Wallet claim challenge has expired. Please request a new challenge.')
  }
  if (
    challenge.userId !== userId ||
    challenge.source !== source ||
    !walletIdentitiesMatch(challenge.traderKey, traderKey, source)
  ) {
    throw new Error('Wallet claim challenge does not match this user, source, or trader.')
  }

  // One conditional UPDATE is the one-time consumption: Postgres serializes
  // concurrent attempts on the row lock and re-checks consumed_at IS NULL, so
  // exactly one request can own the challenge.
  const reservationToken = randomBytes(32).toString('hex')
  const nowIso = new Date().toISOString()
  const { data: reserved, error: reserveError } = await supabase
    .from(CHALLENGE_TABLE)
    .update({ consumed_at: nowIso, reservation_token: reservationToken })
    .eq('nonce', challengeId)
    .eq('user_id', userId)
    .is('consumed_at', null)
    .gt('expires_at', nowIso)
    .select('nonce')
  if (reserveError) throw challengeStoreFailure('reservation', reserveError)

  if (!reserved || reserved.length !== 1) {
    throw new Error('This wallet claim challenge is already in use or has been consumed.')
  }

  return {
    challenge,
    reservation: {
      // Finalize: clear the token so the reservation can never be released.
      consume: async () => {
        const { data, error } = await supabase
          .from(CHALLENGE_TABLE)
          .update({ reservation_token: null })
          .eq('nonce', challengeId)
          .eq('reservation_token', reservationToken)
          .not('consumed_at', 'is', null)
          .select('nonce')
        if (error) throw challengeStoreFailure('consume', error)
        return (data?.length ?? 0) === 1
      },
      // Re-open the challenge after a failed downstream step, but only while
      // this request still owns the reservation.
      release: async () => {
        const { data, error } = await supabase
          .from(CHALLENGE_TABLE)
          .update({ consumed_at: null, reservation_token: null })
          .eq('nonce', challengeId)
          .eq('reservation_token', reservationToken)
          .select('nonce')
        if (error) throw challengeStoreFailure('release', error)
        return (data?.length ?? 0) === 1
      },
    },
  }
}

/**
 * Verify EVM wallet signature using viem.
 */
async function verifyEvmSignature(
  address: string,
  message: string,
  signature: string
): Promise<boolean> {
  try {
    const valid = await verifyMessage({
      address: address as `0x${string}`,
      message,
      signature: signature as `0x${string}`,
    })
    return valid
  } catch (error) {
    logger.error('[verify-wallet] EVM signature verification failed', {}, error as Error)
    return false
  }
}

/**
 * Verify wallet ownership for a DEX trader claim.
 *
 * This performs all validation steps:
 * 1. Validate platform is a DEX
 * 2. Load an authenticated server-issued challenge from Postgres
 * 3. Atomically reserve it with one conditional UPDATE (single use)
 * 4. Verify cryptographic signature
 * 5. Verify wallet matches trader's source_trader_id
 *
 * @throws Error with descriptive message on any validation failure
 */
export async function verifyWalletOwnership(
  supabase: ServiceSupabaseClient,
  userId: string,
  input: WalletVerificationInput
): Promise<WalletVerificationResult> {
  const walletAddress = requireInputString(input.wallet_address, 'wallet_address', 512)
  const signature = requireInputString(input.signature, 'signature', 2048)
  const challengeId = requireInputString(input.challenge_id, 'challenge_id', 64).toLowerCase()
  const platform = requireInputString(input.platform, 'platform', 100).trim().toLowerCase()
  const traderKey =
    input.trader_key === undefined
      ? undefined
      : requireInputString(input.trader_key, 'trader_key', 512)

  // Validate platform is a DEX
  if (!isDexWalletPlatform(platform)) {
    throw new Error(`Platform ${platform} does not support wallet signature verification`)
  }

  const canonicalWalletAddress = canonicalizeWalletIdentity(walletAddress, platform)

  const traderKeyToCheck = canonicalizeWalletIdentity(traderKey || walletAddress, platform)
  const { challenge, reservation } = await reserveWalletClaimChallenge(
    supabase,
    userId,
    platform,
    traderKeyToCheck,
    challengeId
  )

  try {
    // Verify the signature against the exact server-issued message.
    const isValid = await verifyEvmSignature(canonicalWalletAddress, challenge.message, signature)

    if (!isValid) {
      logger.warn('[verify-wallet] Signature verification failed', {
        userId,
        platform,
        chain: 'evm',
      })
      throw new Error('Wallet signature verification failed. Please try signing again.')
    }

    const resolution = await resolveTraderIdentity(supabase, {
      handle: traderKeyToCheck,
      platform,
    })

    // A failed lookup is not "this account does not exist": fail closed 503.
    if (resolution.status === 'error') throw walletChallengeUnavailable()
    if (resolution.status !== 'found') {
      throw new Error('Trader account was not found in Arena.')
    }
    const resolved = resolution.identity

    if (!walletIdentitiesMatch(canonicalWalletAddress, resolved.traderKey, platform)) {
      logger.warn('[verify-wallet] Wallet address mismatch', {
        userId,
        platform,
      })
      throw new Error('Your wallet address does not match this trader account.')
    }

    logger.info('[verify-wallet] Wallet verification passed', {
      userId,
      platform,
      chain: 'evm',
    })

    const verifiedAt = new Date().toISOString()

    return {
      verified: true,
      wallet_address: canonicalWalletAddress,
      chain: 'evm',
      message: 'Wallet ownership verified successfully',
      signed_message: challenge.message,
      challenge_id: challengeId,
      challenge_attestation: {
        challenge_id: challengeId,
        challenge_issued_at: new Date(challenge.issuedAt).toISOString(),
        verified_at: verifiedAt,
        message_sha256: createHash('sha256').update(challenge.message, 'utf8').digest('hex'),
        signature_sha256: createHash('sha256').update(signature, 'utf8').digest('hex'),
      },
      reservation,
    }
  } catch (error) {
    try {
      await reservation.release()
    } catch (releaseError) {
      // Fail closed: a lost cleanup response leaves the challenge consumed
      // until it expires. Never re-open a reservation without its token.
      logger.error(
        '[verify-wallet] Challenge reservation cleanup failed',
        {},
        releaseError as Error
      )
    }
    throw error
  }
}
