import {
  copierKindState,
  isStatsTabEmptyForSource,
  isStatsTabHidden,
  recordsKindState,
  resolveStatsTabAvailability,
} from '../stats-tab-visibility'

const surfaces = (on: string[]) =>
  ({
    surfaces: {
      positions: on.includes('positions'),
      position_history: on.includes('position_history'),
      orders: on.includes('orders'),
      transfers: on.includes('transfers'),
      copiers: on.includes('copiers'),
    },
  }) as NonNullable<Parameters<typeof isStatsTabEmptyForSource>[0]>

describe('isStatsTabEmptyForSource', () => {
  it('is empty when the source supports nothing the Stats tab shows', () => {
    expect(isStatsTabEmptyForSource(surfaces([]))).toBe(true)
  })

  it('does not count current positions, which live on the Portfolio tab', () => {
    expect(isStatsTabEmptyForSource(surfaces(['positions']))).toBe(true)
  })

  it.each(['orders', 'transfers', 'copiers', 'position_history'])(
    'needs the trader to be asked when the source supports %s',
    (kind) => {
      expect(isStatsTabEmptyForSource(surfaces([kind]))).toBe(false)
    }
  )

  it('is not empty while the capability is not known yet', () => {
    expect(isStatsTabEmptyForSource(null)).toBe(false)
    expect(isStatsTabEmptyForSource(undefined)).toBe(false)
  })
})

describe('recordsKindState', () => {
  const answered = { rows: [], hasFirstPage: true, isPendingUpstream: false, isInitialError: false }

  it('is loading until the first page answers', () => {
    expect(recordsKindState('orders', { ...answered, hasFirstPage: false })).toBe('loading')
  })

  it('has rows as soon as any row exists', () => {
    expect(recordsKindState('orders', { ...answered, rows: [{}] })).toBe('rows')
  })

  it('is none for an answered page without rows', () => {
    expect(recordsKindState('transfers', answered)).toBe('none')
  })

  it('is unavailable, not none, when the request failed', () => {
    expect(
      recordsKindState('orders', { ...answered, hasFirstPage: false, isInitialError: true })
    ).toBe('unavailable')
  })

  it('is unavailable for a pending orders/transfers page, which shows the retry panel', () => {
    expect(recordsKindState('orders', { ...answered, isPendingUpstream: true })).toBe('unavailable')
    expect(recordsKindState('transfers', { ...answered, isPendingUpstream: true })).toBe(
      'unavailable'
    )
  })

  it('is none for pending position history, for which the tab draws nothing', () => {
    expect(recordsKindState('position_history', { ...answered, isPendingUpstream: true })).toBe(
      'none'
    )
  })
})

describe('copierKindState', () => {
  const base = { aggregate: null, isPendingUpstream: false, error: null }
  const aggregate = { copierCount: null, totalCopierPnl: null, pnlDistribution: [] }

  it('is loading before any answer', () => {
    expect(copierKindState(base)).toBe('loading')
  })

  it('has data for a copier count above zero or a distribution', () => {
    expect(copierKindState({ ...base, aggregate: { ...aggregate, copierCount: 3 } })).toBe('rows')
    expect(
      copierKindState({
        ...base,
        aggregate: { ...aggregate, pnlDistribution: [{ bucket: '0-10', count: 1 }] },
      })
    ).toBe('rows')
  })

  it('is none for an aggregate with no copiers and no figures', () => {
    expect(copierKindState({ ...base, aggregate })).toBe('none')
    expect(copierKindState({ ...base, aggregate: { ...aggregate, copierCount: 0 } })).toBe('none')
  })

  it('is unavailable when pending upstream or failed', () => {
    expect(copierKindState({ ...base, isPendingUpstream: true })).toBe('unavailable')
    // A stored-only request that found nothing published is an answer.
    expect(copierKindState({ ...base, isAbsent: true })).toBe('none')
    expect(copierKindState({ ...base, error: new Error('boom') })).toBe('unavailable')
  })
})

describe('resolveStatsTabAvailability', () => {
  const all = surfaces(['orders', 'transfers', 'copiers', 'position_history'])

  it('is unknown while the capability is not known', () => {
    expect(resolveStatsTabAvailability(null, {})).toBe('unknown')
  })

  it('is empty without any request when the source supports nothing', () => {
    expect(resolveStatsTabAvailability(surfaces(['positions']), {})).toBe('empty')
  })

  it('is unknown while a supported kind has not answered and none has data', () => {
    expect(
      resolveStatsTabAvailability(all, {
        orders: 'none',
        transfers: 'loading',
        copiers: 'none',
        position_history: 'none',
      })
    ).toBe('unknown')
    // A supported kind without a reported state counts as not answered.
    expect(resolveStatsTabAvailability(all, { orders: 'none' })).toBe('unknown')
  })

  it('has data as soon as one kind has rows, even while others load or fail', () => {
    expect(
      resolveStatsTabAvailability(all, {
        orders: 'loading',
        transfers: 'unavailable',
        copiers: 'rows',
        position_history: 'none',
      })
    ).toBe('has_data')
  })

  it('is empty only when every supported kind answered with nothing', () => {
    expect(
      resolveStatsTabAvailability(all, {
        orders: 'none',
        transfers: 'none',
        copiers: 'none',
        position_history: 'none',
      })
    ).toBe('empty')
    expect(resolveStatsTabAvailability(surfaces(['orders']), { orders: 'none' })).toBe('empty')
  })

  it('is unavailable, not empty, when a kind failed and nothing has data', () => {
    expect(
      resolveStatsTabAvailability(all, {
        orders: 'unavailable',
        transfers: 'none',
        copiers: 'none',
        position_history: 'none',
      })
    ).toBe('unavailable')
  })
})

describe('isStatsTabHidden', () => {
  it('hides a confirmed-empty tab even if it was kept open', () => {
    expect(isStatsTabHidden('empty', false)).toBe(true)
    expect(isStatsTabHidden('empty', true)).toBe(true)
  })

  it('does not offer the tab while unknown, unless it is already open', () => {
    expect(isStatsTabHidden('unknown', false)).toBe(true)
    expect(isStatsTabHidden('unknown', true)).toBe(false)
  })

  it('shows the tab with data or after a failed request', () => {
    expect(isStatsTabHidden('has_data', false)).toBe(false)
    expect(isStatsTabHidden('unavailable', false)).toBe(false)
  })
})
