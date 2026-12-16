const mockLoggerError = jest.fn()
jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: { error: (...a: unknown[]) => mockLoggerError(...a) },
}))

import type { SupabaseClient } from '@supabase/supabase-js'
import { getBotHeader } from '../bot-header'

function client(result: { data: unknown; error: unknown }) {
  return { rpc: jest.fn().mockResolvedValue(result) } as unknown as SupabaseClient
}

describe('getBotHeader', () => {
  beforeEach(() => mockLoggerError.mockClear())

  it('logs an RPC error instead of folding it silently into "no header"', async () => {
    const error = { code: '42883', message: 'function does not exist' }
    await expect(
      getBotHeader(client({ data: null, error }), { source: 's', traderKey: 'k' })
    ).resolves.toBeNull()
    expect(mockLoggerError).toHaveBeenCalledWith(
      '[serving] RPC arena_bot_header failed',
      expect.objectContaining({ code: '42883' })
    )
  })

  it('returns null without logging when the bot simply has no header', async () => {
    await expect(
      getBotHeader(client({ data: null, error: null }), { source: 's', traderKey: 'k' })
    ).resolves.toBeNull()
    expect(mockLoggerError).not.toHaveBeenCalled()
  })
})
