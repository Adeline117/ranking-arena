import {
  DATABASE_MAX_ROWS_PER_GENERATION,
  PublicationLimitsConfigError,
  resolveMaxRowsPerGeneration,
  resolveSourcePublicationRankLimits,
} from '../publication-limits'

describe('resolveSourcePublicationRankLimits', () => {
  it('defaults to 1000 for every source of every season (unchanged behaviour)', () => {
    for (const raw of [undefined, '', '   ']) {
      const limits = resolveSourcePublicationRankLimits('90D', raw)
      expect(limits.defaultLimit).toBe(1000)
      expect(limits.bySource.size).toBe(0)
      expect(limits.limitFor('bybit')).toBe(1000)
      expect(limits.description).toBe('rank limits: default 1000 (built-in)')
    }
  })

  it('applies season source > source > season default > default', () => {
    const raw = JSON.stringify({
      default: 2000,
      sources: { bybit: 3000, binance_futures: 5000 },
      seasons: {
        '90D': { default: 2500, sources: { bybit: 7000 } },
        '7D': { sources: { binance_futures: 1000 } },
      },
    })
    const s90 = resolveSourcePublicationRankLimits('90D', raw)
    expect(s90.defaultLimit).toBe(2500)
    expect(s90.limitFor('bybit')).toBe(7000)
    expect(s90.limitFor('binance_futures')).toBe(5000)
    expect(s90.limitFor('okx_futures')).toBe(2500)
    const s7 = resolveSourcePublicationRankLimits('7D', raw)
    expect(s7.defaultLimit).toBe(2000)
    expect(s7.limitFor('binance_futures')).toBe(1000)
    expect(s7.limitFor('bybit')).toBe(3000)
    const s30 = resolveSourcePublicationRankLimits('30D', raw)
    expect(s30.description).toBe(
      'rank limits: default 2000, binance_futures=5000, bybit=3000 (SOURCE_PUBLICATION_RANK_LIMITS)'
    )
  })

  it('drops overrides equal to the default so one-call reads stay possible', () => {
    const limits = resolveSourcePublicationRankLimits('90D', '{"sources": {"bybit": 1000}}')
    expect(limits.bySource.size).toBe(0)
  })

  it.each([
    ['not JSON', '{'],
    ['not an object', '[1000]'],
    ['an unknown key', '{"limit": 1000}'],
    ['an unknown season', '{"seasons": {"1Y": {}}}'],
    ['an unknown season key', '{"seasons": {"7D": {"max": 1}}}'],
    ['zero', '{"default": 0}'],
    ['a fraction', '{"default": 1000.5}'],
    ['a string', '{"default": "1000"}'],
    ['above the ceiling', '{"default": 100001}'],
    ['a malformed source', '{"sources": {"Bybit": 1000}}'],
    ['an invalid limit in another season', '{"seasons": {"7D": {"default": -1}}}'],
  ])('refuses %s', (_label, raw) => {
    expect(() => resolveSourcePublicationRankLimits('90D', raw)).toThrow(
      PublicationLimitsConfigError
    )
  })
})

describe('resolveMaxRowsPerGeneration', () => {
  it('defaults to the database bound of 64,000', () => {
    expect(resolveMaxRowsPerGeneration(undefined)).toBe(DATABASE_MAX_ROWS_PER_GENERATION)
    expect(resolveMaxRowsPerGeneration('')).toBe(64_000)
  })

  it('accepts a lower bound', () => {
    expect(resolveMaxRowsPerGeneration('40000')).toBe(40_000)
  })

  it.each(['0', '-5', '1e4', 'abc', '64001', '100000'])('refuses %s', (raw) => {
    expect(() => resolveMaxRowsPerGeneration(raw)).toThrow(PublicationLimitsConfigError)
  })
})
