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
  it('is empty when the source supports no record kind shown on the Stats tab', () => {
    expect(isStatsTabEmptyForSource(surfaces([]), 0)).toBe(true)
  })

  it('does not count positions and position history, which live on the Portfolio tab', () => {
    expect(isStatsTabEmptyForSource(surfaces(['positions', 'position_history']), 0)).toBe(true)
  })

  it.each(['orders', 'transfers', 'copiers'])(
    'keeps the tab when the source supports %s',
    (kind) => {
      expect(isStatsTabEmptyForSource(surfaces([kind]), 0)).toBe(false)
    }
  )

  it('keeps the tab when there is published position history', () => {
    expect(isStatsTabEmptyForSource(surfaces([]), 3)).toBe(false)
  })

  it('keeps the tab while the capability is not known yet', () => {
    expect(isStatsTabEmptyForSource(null, 0)).toBe(false)
    expect(isStatsTabEmptyForSource(undefined, 0)).toBe(false)
  })
})
