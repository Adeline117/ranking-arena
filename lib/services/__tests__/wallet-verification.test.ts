/**
 * Wallet claim challenge and signature verification security tests.
 *
 * Challenges live in public.wallet_claim_challenges (#786); the fake store
 * evaluates the same PostgREST filters the service sends.
 */

jest.mock('viem', () => ({
  verifyMessage: jest.fn().mockResolvedValue(true),
}))

jest.mock('@/lib/data/trader/resolve-identity', () => ({
  resolveTraderIdentity: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}))

import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import { logger } from '@/lib/logger'
import { createWalletClaimChallenge, verifyWalletOwnership } from '../wallet-verification'
import {
  createWalletChallengeStore,
  postgrestError,
} from '@/lib/services/testing/wallet-claim-challenge-store'

type ServiceClient = Parameters<typeof verifyWalletOwnership>[0]

const mockedResolveTrader = jest.mocked(resolveTraderIdentity)
const mockedLogger = jest.mocked(logger)

const checksumEvm = '0xAbCdEf0123456789aBCdEf0123456789AbCdEf01'
const canonicalEvm = checksumEvm.toLowerCase()

function verifyInput(challengeId: string, overrides: Record<string, unknown> = {}) {
  return {
    wallet_address: canonicalEvm,
    signature: '0xsigned',
    challenge_id: challengeId,
    platform: 'hyperliquid',
    trader_key: canonicalEvm,
    ...overrides,
  }
}

describe('authenticated wallet claim challenges', () => {
  let store: ReturnType<typeof createWalletChallengeStore>
  let supabase: ServiceClient

  beforeEach(() => {
    jest.clearAllMocks()
    store = createWalletChallengeStore()
    supabase = store.client as unknown as ServiceClient
    mockedResolveTrader.mockResolvedValue({
      status: 'found',
      identity: {
        platform: 'hyperliquid',
        traderKey: canonicalEvm,
        handle: null,
        avatarUrl: null,
      },
    })
  })

  it('binds the signed message to Arena, the authenticated user, source, trader, nonce, and expiry', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      checksumEvm
    )

    expect(challenge.challenge_id).toMatch(/^[a-f0-9]{64}$/)
    expect(challenge.message).toContain('Domain: www.arenafi.org')
    expect(challenge.message).toContain('User ID: user-1')
    expect(challenge.message).toContain('Source: hyperliquid')
    expect(challenge.message).toContain(`Trader ID: ${canonicalEvm}`)
    expect(challenge.message).toContain(`Nonce: ${challenge.challenge_id}`)
    expect(challenge.message).toContain('Expiration Time:')

    const row = store.find(challenge.challenge_id)
    expect(row).toMatchObject({
      user_id: 'user-1',
      source: 'hyperliquid',
      trader_key: canonicalEvm,
      domain: 'www.arenafi.org',
      message: challenge.message,
      expires_at: challenge.expires_at,
      consumed_at: null,
      reservation_token: null,
    })
    // TTL stays five minutes.
    expect(Date.parse(row!.expires_at) - Date.parse(row!.issued_at)).toBe(300_000)
  })

  it('deletes only this user’s expired challenges when issuing a new one', async () => {
    const stale = await createWalletClaimChallenge(supabase, 'user-1', 'hyperliquid', canonicalEvm)
    const otherUser = await createWalletClaimChallenge(supabase, 'user-2', 'gmx', canonicalEvm)
    const live = await createWalletClaimChallenge(supabase, 'user-1', 'gmx', canonicalEvm)
    for (const nonce of [stale.challenge_id, otherUser.challenge_id]) {
      const row = store.find(nonce)!
      row.expires_at = new Date(Date.now() - 1_000).toISOString()
    }

    await createWalletClaimChallenge(supabase, 'user-1', 'hyperliquid', canonicalEvm)

    expect(store.find(stale.challenge_id)).toBeUndefined()
    expect(store.find(otherUser.challenge_id)).toBeDefined()
    expect(store.find(live.challenge_id)).toBeDefined()
  })

  it('verifies a valid challenge once and records its consumption', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )

    const verification = await verifyWalletOwnership(
      supabase,
      'user-1',
      verifyInput(challenge.challenge_id, { wallet_address: checksumEvm })
    )

    expect(verification).toMatchObject({
      verified: true,
      wallet_address: canonicalEvm,
      signed_message: challenge.message,
      challenge_id: challenge.challenge_id,
    })
    expect(store.find(challenge.challenge_id)?.consumed_at).not.toBeNull()
  })

  it('rejects a challenge replayed by another authenticated user and leaves it unconsumed', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )

    await expect(
      verifyWalletOwnership(supabase, 'user-2', verifyInput(challenge.challenge_id))
    ).rejects.toThrow('does not match this user, source, or trader')

    expect(store.find(challenge.challenge_id)?.consumed_at).toBeNull()
  })

  it('rejects a challenge replayed across sources', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )

    await expect(
      verifyWalletOwnership(
        supabase,
        'user-1',
        verifyInput(challenge.challenge_id, { platform: 'gmx' })
      )
    ).rejects.toThrow('does not match this user, source, or trader')
  })

  it('rejects an expired challenge even if its row remains', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    const row = store.find(challenge.challenge_id)!
    const issuedAt = Date.now() - 301_000
    const expiresAt = Date.now() - 1_000
    row.issued_at = new Date(issuedAt).toISOString()
    row.expires_at = new Date(expiresAt).toISOString()
    row.message = row.message
      .replace(/Issued At: .+/, `Issued At: ${row.issued_at}`)
      .replace(/Expiration Time: .+/, `Expiration Time: ${row.expires_at}`)

    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toThrow('challenge has expired')
    expect(row.consumed_at).toBeNull()
  })

  it('treats a stored message that differs from the canonical text as missing', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    store.find(challenge.challenge_id)!.message += '\nExtra: line'

    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toThrow('challenge has expired')
  })

  it('atomically admits only one of two concurrent uses of the same challenge', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    const input = verifyInput(challenge.challenge_id)

    const results = await Promise.allSettled([
      verifyWalletOwnership(supabase, 'user-1', input),
      verifyWalletOwnership(supabase, 'user-1', input),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason.message).toContain(
      'already in use or has been consumed'
    )
  })

  it('fails closed with a 503 when the trader identity lookup errors', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    mockedResolveTrader.mockResolvedValueOnce({ status: 'error' })

    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('releases only its own reservation after a downstream verification failure so retry can succeed', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    mockedResolveTrader.mockResolvedValueOnce({ status: 'not_found' })
    const input = verifyInput(challenge.challenge_id)

    await expect(verifyWalletOwnership(supabase, 'user-1', input)).rejects.toThrow(
      'Trader account was not found'
    )
    expect(store.find(challenge.challenge_id)).toMatchObject({
      consumed_at: null,
      reservation_token: null,
    })

    await expect(verifyWalletOwnership(supabase, 'user-1', input)).resolves.toMatchObject({
      verified: true,
      challenge_id: challenge.challenge_id,
    })
  })

  it('cannot release a reservation after losing its ownership', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    const verification = await verifyWalletOwnership(
      supabase,
      'user-1',
      verifyInput(challenge.challenge_id)
    )
    const row = store.find(challenge.challenge_id)!
    row.reservation_token = 'another-request-owner'

    await expect(verification.reservation.release()).resolves.toBe(false)
    expect(row.reservation_token).toBe('another-request-owner')
    expect(row.consumed_at).not.toBeNull()
  })

  it('finalizes a consumed challenge so neither release nor replay can reopen it', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )
    const verification = await verifyWalletOwnership(
      supabase,
      'user-1',
      verifyInput(challenge.challenge_id)
    )

    await expect(verification.reservation.consume()).resolves.toBe(true)
    expect(store.find(challenge.challenge_id)?.reservation_token).toBeNull()
    await expect(verification.reservation.release()).resolves.toBe(false)
    expect(store.find(challenge.challenge_id)?.consumed_at).not.toBeNull()

    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toThrow('already in use or has been consumed')
  })

  it.each([
    ['42P01', true],
    ['PGRST205', true],
    ['08006', false],
  ])(
    'fails closed with 503 and logs when issuance hits database error %s',
    async (code, missingTable) => {
      store.failNext('insert', postgrestError(code))

      await expect(
        createWalletClaimChallenge(supabase, 'user-1', 'hyperliquid', canonicalEvm)
      ).rejects.toMatchObject({
        message: expect.stringContaining('temporarily unavailable'),
        code: 'SERVICE_UNAVAILABLE',
        statusCode: 503,
        retryAfter: 30,
      })
      expect(mockedLogger.error).toHaveBeenCalledWith(
        '[verify-wallet] Challenge store insert failed',
        { code, missingTable },
        expect.any(Error)
      )
    }
  )

  it('fails closed with 503 and logs when the challenge lookup or reservation fails', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )

    store.failNext('select', postgrestError('PGRST205'))
    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 })
    expect(mockedLogger.error).toHaveBeenCalledWith(
      '[verify-wallet] Challenge store lookup failed',
      { code: 'PGRST205', missingTable: true },
      expect.any(Error)
    )

    store.failNext('update', postgrestError('57014'))
    await expect(
      verifyWalletOwnership(supabase, 'user-1', verifyInput(challenge.challenge_id))
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', statusCode: 503 })
    expect(mockedLogger.error).toHaveBeenCalledWith(
      '[verify-wallet] Challenge store reservation failed',
      { code: '57014', missingTable: false },
      expect.any(Error)
    )
    expect(store.find(challenge.challenge_id)?.consumed_at).toBeNull()
  })

  it('retries a nonce collision and still issues a challenge', async () => {
    store.failNext('insert', postgrestError('23505'))

    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      canonicalEvm
    )

    expect(store.find(challenge.challenge_id)).toBeDefined()
    expect(store.calls.filter((call) => call.op === 'insert')).toHaveLength(2)
  })

  it('logs but tolerates a failed expired-row cleanup', async () => {
    store.failNext('delete', postgrestError('57014'))

    await expect(
      createWalletClaimChallenge(supabase, 'user-1', 'hyperliquid', canonicalEvm)
    ).resolves.toMatchObject({ challenge_id: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(mockedLogger.warn).toHaveBeenCalledWith(
      '[verify-wallet] Expired challenge cleanup failed',
      expect.objectContaining({ code: '57014' })
    )
  })

  it('rejects the legacy freely constructed message format without a server challenge id', async () => {
    await expect(
      verifyWalletOwnership(supabase, 'user-1', {
        wallet_address: canonicalEvm,
        signature: '0xsigned',
        message: `I am claiming trader profile ${canonicalEvm} on Arena. Timestamp: ${Date.now()}`,
        platform: 'hyperliquid',
        trader_key: canonicalEvm,
      } as unknown as Parameters<typeof verifyWalletOwnership>[2])
    ).rejects.toThrow('challenge_id must be a non-empty string')
  })
})

describe('chain-specific wallet identity verification', () => {
  let store: ReturnType<typeof createWalletChallengeStore>
  let supabase: ServiceClient

  beforeEach(() => {
    jest.clearAllMocks()
    store = createWalletChallengeStore()
    supabase = store.client as unknown as ServiceClient
  })

  it.each(['gains', 'aevo', 'dydx', 'jupiter_perps', 'drift'])(
    'does not issue a challenge for retired or blocked source %s',
    async (source) => {
      await expect(
        createWalletClaimChallenge(supabase, 'user-1', source, canonicalEvm)
      ).rejects.toThrow('does not support wallet signature verification')
      expect(store.calls).toHaveLength(0)
    }
  )

  it('canonicalizes EVM checksum case for lookup and storage', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      checksumEvm
    )
    mockedResolveTrader.mockResolvedValue({
      status: 'found',
      identity: {
        platform: 'hyperliquid',
        traderKey: canonicalEvm,
        handle: null,
        avatarUrl: null,
      },
    })

    await expect(
      verifyWalletOwnership(
        supabase,
        'user-1',
        verifyInput(challenge.challenge_id, { wallet_address: checksumEvm })
      )
    ).resolves.toMatchObject({
      verified: true,
      wallet_address: canonicalEvm,
      chain: 'evm',
    })
    expect(store.find(challenge.challenge_id)?.trader_key).toBe(canonicalEvm)
    expect(mockedResolveTrader).toHaveBeenCalledWith(supabase, {
      handle: canonicalEvm,
      platform: 'hyperliquid',
    })
  })

  it('rejects non-string nested wallet input before challenge reservation', async () => {
    await expect(
      verifyWalletOwnership(supabase, 'user-1', {
        wallet_address: { value: canonicalEvm } as unknown as string,
        signature: '0xsigned',
        challenge_id: 'a'.repeat(64),
        platform: 'hyperliquid',
        trader_key: canonicalEvm,
      })
    ).rejects.toThrow('wallet_address must be a non-empty string')
    expect(mockedResolveTrader).not.toHaveBeenCalled()
    expect(store.calls).toHaveLength(0)
  })
})
