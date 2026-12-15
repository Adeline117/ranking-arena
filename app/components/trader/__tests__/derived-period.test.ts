import { isDerivedPeriod } from '../derived-period'

const okx = { timeframes: { '7': 'derived', '30': 'derived', '90': 'native' } } as const
const bots = { timeframes: { '7': 'derived', '30': 'native', '90': 'absent' } } as const

describe('isDerivedPeriod (#1264)', () => {
  it('follows the capability of the window the header shows', () => {
    expect(isDerivedPeriod(okx, '7d')).toBe(true)
    expect(isDerivedPeriod(okx, '30d')).toBe(true)
    expect(isDerivedPeriod(okx, '90d')).toBe(false)
  })

  it('does not call an absent period derived', () => {
    expect(isDerivedPeriod(bots, '90d')).toBe(false)
    expect(isDerivedPeriod(bots, '30d')).toBe(false)
    expect(isDerivedPeriod(bots, '7d')).toBe(true)
  })

  it('is false when the capabilities or the window are unknown', () => {
    expect(isDerivedPeriod(null, '7d')).toBe(false)
    expect(isDerivedPeriod(undefined, '7d')).toBe(false)
    expect(isDerivedPeriod(okx, undefined)).toBe(false)
    expect(isDerivedPeriod(okx, null)).toBe(false)
    expect(isDerivedPeriod(okx, '14d')).toBe(false)
    expect(isDerivedPeriod(okx, '7D')).toBe(false)
  })
})
