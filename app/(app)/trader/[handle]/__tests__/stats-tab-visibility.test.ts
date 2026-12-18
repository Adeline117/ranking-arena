import { isStatsTabEmptyForSource } from '../stats-tab-visibility'

const surfaces = (on: string[]) =>
  ({
    surfaces: {
      positions: on.includes('positions'),
      position_history: on.includes('position_history'),
      orders: on.includes('orders'),
      transfers: on.includes('transfers'),
      copiers: on.includes('copiers'),
    },
  }) as Parameters<typeof isStatsTabEmptyForSource>[0]

describe('isStatsTabEmptyForSource', () => {
  it('is empty when the source supports nothing the Stats tab shows', () => {
    expect(isStatsTabEmptyForSource(surfaces([]))).toBe(true)
  })

  it('does not count current positions, which live on the Portfolio tab', () => {
    expect(isStatsTabEmptyForSource(surfaces(['positions']))).toBe(true)
  })

  it.each(['orders', 'transfers', 'copiers', 'position_history'])(
    'keeps the tab when the source supports %s, whether or not rows have loaded',
    (kind) => {
      expect(isStatsTabEmptyForSource(surfaces([kind]))).toBe(false)
    }
  )

  it('keeps the tab while the capability is not known yet', () => {
    expect(isStatsTabEmptyForSource(null)).toBe(false)
    expect(isStatsTabEmptyForSource(undefined)).toBe(false)
  })
})
