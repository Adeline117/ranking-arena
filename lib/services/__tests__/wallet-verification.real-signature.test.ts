/**
 * End-to-end cryptography for the wallet claim: a real secp256k1 key signs the
 * exact server-issued challenge text with EIP-191 personal_sign (what
 * DexVerifyForm asks MetaMask for), and the real viem verifier must accept it.
 * The other wallet tests mock `verifyMessage`, so without this file a change
 * to the challenge text, its encoding or the verifier call could break every
 * real claim while every test stays green.
 */

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

jest.mock('@/lib/data/trader/resolve-identity', () => ({
  resolveTraderIdentity: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}))

import { resolveTraderIdentity } from '@/lib/data/trader/resolve-identity'
import { createWalletClaimChallenge, verifyWalletOwnership } from '../wallet-verification'
import { createWalletChallengeStore } from '@/lib/services/testing/wallet-claim-challenge-store'

type ServiceClient = Parameters<typeof verifyWalletOwnership>[0]

const mockedResolveTrader = jest.mocked(resolveTraderIdentity)
let supabase: ServiceClient

describe('wallet claim with a real signature', () => {
  const owner = privateKeyToAccount(generatePrivateKey())
  const traderKey = owner.address.toLowerCase()

  beforeEach(() => {
    jest.clearAllMocks()
    supabase = createWalletChallengeStore().client as unknown as ServiceClient
    mockedResolveTrader.mockResolvedValue({
      status: 'found',
      identity: {
        platform: 'hyperliquid',
        traderKey,
        handle: null,
        avatarUrl: null,
      },
    })
  })

  async function claimWith(signer: ReturnType<typeof privateKeyToAccount>) {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      owner.address
    )
    const signature = await signer.signMessage({ message: challenge.message })
    return verifyWalletOwnership(supabase, 'user-1', {
      wallet_address: owner.address,
      signature,
      challenge_id: challenge.challenge_id,
      platform: 'hyperliquid',
      trader_key: traderKey,
    })
  }

  it('accepts the owner signing the exact challenge text', async () => {
    const result = await claimWith(owner)
    expect(result).toEqual(expect.objectContaining({ verified: true }))
  })

  it('rejects a signature from a different key for the same wallet', async () => {
    const intruder = privateKeyToAccount(generatePrivateKey())
    await expect(claimWith(intruder)).rejects.toThrow()
  })

  it('rejects the owner signature once the challenge text is altered', async () => {
    const challenge = await createWalletClaimChallenge(
      supabase,
      'user-1',
      'hyperliquid',
      owner.address
    )
    const signature = await owner.signMessage({
      message: challenge.message.replace('User ID: user-1', 'User ID: user-2'),
    })
    await expect(
      verifyWalletOwnership(supabase, 'user-1', {
        wallet_address: owner.address,
        signature,
        challenge_id: challenge.challenge_id,
        platform: 'hyperliquid',
        trader_key: traderKey,
      })
    ).rejects.toThrow()
  })
})
