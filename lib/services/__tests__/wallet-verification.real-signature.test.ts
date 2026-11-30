/**
 * End-to-end cryptography for the wallet claim: a real secp256k1 key signs the
 * exact server-issued challenge text with EIP-191 personal_sign (what
 * DexVerifyForm asks MetaMask for), and the real viem verifier must accept it.
 * The other wallet tests mock `verifyMessage`, so without this file a change
 * to the challenge text, its encoding or the verifier call could break every
 * real claim while every test stays green.
 */

import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

jest.mock('@/lib/data/unified', () => ({
  resolveTrader: jest.fn(),
}))

jest.mock('@/lib/cache/redis-client', () => ({
  getSharedRedis: jest.fn(),
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}))

import { resolveTrader } from '@/lib/data/unified'
import { getSharedRedis } from '@/lib/cache/redis-client'
import { createWalletClaimChallenge, verifyWalletOwnership } from '../wallet-verification'

const mockedResolveTrader = jest.mocked(resolveTrader)
const mockedGetSharedRedis = jest.mocked(getSharedRedis)
const supabase = {} as Parameters<typeof verifyWalletOwnership>[0]

// Like @upstash/redis with its default automaticDeserialization: a JSON value
// written as a string is read back as the parsed object.
function memoryRedis() {
  const values = new Map<string, string>()
  return {
    get: jest.fn(async (key: string) => {
      const raw = values.get(key)
      if (raw === undefined) return null
      try {
        return JSON.parse(raw)
      } catch {
        return raw
      }
    }),
    set: jest.fn(async (key: string, value: unknown, options?: { nx?: boolean }) => {
      if (options?.nx && values.has(key)) return null
      values.set(key, String(value))
      return 'OK'
    }),
    eval: jest.fn(async (script: string, keys: string[], args: string[]) => {
      const key = keys[0]
      if (values.get(key) !== args[0]) return 0
      if (script.includes("'consumed'")) values.set(key, 'consumed')
      else values.delete(key)
      return 1
    }),
  }
}

describe('wallet claim with a real signature', () => {
  const owner = privateKeyToAccount(generatePrivateKey())
  const traderKey = owner.address.toLowerCase()

  beforeEach(() => {
    jest.clearAllMocks()
    mockedGetSharedRedis.mockResolvedValue(memoryRedis() as never)
    mockedResolveTrader.mockResolvedValue({
      platform: 'hyperliquid',
      traderKey,
      handle: null,
      avatarUrl: null,
    } as never)
  })

  async function claimWith(signer: ReturnType<typeof privateKeyToAccount>) {
    const challenge = await createWalletClaimChallenge('user-1', 'hyperliquid', owner.address)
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
    const challenge = await createWalletClaimChallenge('user-1', 'hyperliquid', owner.address)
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
