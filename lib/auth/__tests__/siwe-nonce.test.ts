jest.mock('@/lib/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))

import { consumeSiweNonce, isSiweMessageFresh } from '../siwe-nonce'

const NOW = Date.parse('2026-12-15T10:00:00.000Z')
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString()

describe('isSiweMessageFresh', () => {
  it.each([
    [{ issuedAt: iso(0) }, true],
    [{ issuedAt: iso(-9 * 60_000), expirationTime: iso(60_000) }, true],
    [{ issuedAt: iso(60_000) }, true],
    [{}, false],
    [{ issuedAt: 'not a date' }, false],
    [{ issuedAt: iso(-10 * 60_000 - 1) }, false],
    [{ issuedAt: iso(6 * 60_000) }, false],
    [{ issuedAt: iso(0), expirationTime: iso(0) }, false],
    [{ issuedAt: iso(0), expirationTime: 'garbage' }, false],
  ])('%j -> %s', (fields, expected) => {
    expect(isSiweMessageFresh(fields, NOW)).toBe(expected)
  })
})

describe('consumeSiweNonce', () => {
  const client = (result: unknown) =>
    ({ rpc: jest.fn().mockResolvedValue(result) }) as unknown as Parameters<
      typeof consumeSiweNonce
    >[0]

  it('maps the atomic consume result', async () => {
    expect(await consumeSiweNonce(client({ data: true, error: null }), 'n')).toBe('consumed')
    expect(await consumeSiweNonce(client({ data: false, error: null }), 'n')).toBe('rejected')
    expect(await consumeSiweNonce(client({ data: null, error: null }), 'n')).toBe('rejected')
    expect(await consumeSiweNonce(client({ data: null, error: { code: 'X' } }), 'n')).toBe(
      'unavailable'
    )
  })
})
