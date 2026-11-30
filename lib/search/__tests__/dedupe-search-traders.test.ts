import { dedupeSearchTraders } from '../dedupe-search-traders'

const names: Record<string, string> = {
  binance_futures: 'Binance',
  binance_spot: 'Binance',
  bybit: 'Bybit',
}
const exchangeName = (platform: string) => names[platform] ?? platform

describe('dedupeSearchTraders', () => {
  it('drops the identity-only echo of a ranked trader with the same exchange name + handle', () => {
    const result = dedupeSearchTraders(
      [
        { platform: 'binance_futures', traderKey: 'Btc星辰', handle: 'Btc星辰' },
        {
          platform: 'binance_futures',
          traderKey: 'ABC123',
          handle: 'Btc星辰',
          rank: 261,
          roi: 104.8,
          arenaScore: 82,
        },
      ],
      exchangeName
    )
    expect(result).toHaveLength(1)
    expect(result[0].traderKey).toBe('ABC123')
  })

  it('keeps the data-bearing row when the exact same identity repeats', () => {
    const result = dedupeSearchTraders(
      [
        { platform: 'bybit', traderKey: 'k1', handle: 'alpha' },
        { platform: 'BYBIT', traderKey: 'k1', handle: 'alpha', rank: 3 },
      ],
      exchangeName
    )
    expect(result).toEqual([{ platform: 'BYBIT', traderKey: 'k1', handle: 'alpha', rank: 3 }])
  })

  it('keeps two distinct ranked traders that share a display name', () => {
    const result = dedupeSearchTraders(
      [
        { platform: 'binance_futures', traderKey: 'a', handle: 'Moon', rank: 1 },
        { platform: 'binance_spot', traderKey: 'b', handle: 'Moon', rank: 9 },
      ],
      exchangeName
    )
    expect(result).toHaveLength(2)
  })

  it('collapses repeated identity-only rows with the same display identity', () => {
    const result = dedupeSearchTraders(
      [
        { platform: 'binance_futures', traderKey: 'x', handle: 'Zed' },
        { platform: 'binance_spot', traderKey: 'y', handle: 'zed' },
        { platform: 'bybit', traderKey: 'z', handle: 'Zed' },
      ],
      exchangeName
    )
    expect(result.map((t) => t.traderKey)).toEqual(['x', 'z'])
  })
})
