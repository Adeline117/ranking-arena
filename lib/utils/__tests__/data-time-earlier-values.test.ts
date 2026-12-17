import { earlierValuesAsOf } from '../data-time'

const NOW = Date.parse('2026-12-17T02:00:00Z')

describe('earlierValuesAsOf (#1460)', () => {
  it('returns the oldest value time when it is more than an hour before the row time', () => {
    expect(earlierValuesAsOf('2026-12-17T01:00:00Z', '2026-12-16T22:00:00Z', NOW)).toBe(
      '2026-12-16T22:00:00.000Z'
    )
  })

  it('says nothing for a small gap or an unusable time', () => {
    expect(earlierValuesAsOf('2026-12-17T01:00:00Z', '2026-12-17T00:50:00Z', NOW)).toBeNull()
    expect(earlierValuesAsOf('2026-12-17T01:00:00Z', null, NOW)).toBeNull()
    expect(earlierValuesAsOf(null, '2026-12-16T22:00:00Z', NOW)).toBeNull()
    expect(earlierValuesAsOf('2026-12-17T01:00:00Z', 'not a time', NOW)).toBeNull()
  })
})
