import { headlineEntryAsOf, resolveHeaderDataTime } from '../header-data-time'

describe('resolveHeaderDataTime', () => {
  it('prefers the detail source watermark', () => {
    expect(resolveHeaderDataTime('2026-08-01T00:00:00Z', '2026-08-02T00:00:00Z')).toBe(
      '2026-08-01T00:00:00.000Z'
    )
  })

  it('falls back to the serving snapshot capture time', () => {
    expect(resolveHeaderDataTime(null, '2026-08-02T00:00:00Z')).toBe('2026-08-02T00:00:00.000Z')
  })

  it('treats the epoch sentinel and invalid values as unknown', () => {
    expect(resolveHeaderDataTime('1970-01-01T00:00:00Z', 'nope')).toBeUndefined()
    expect(resolveHeaderDataTime(undefined, undefined)).toBeUndefined()
  })
})

describe('headlineEntryAsOf', () => {
  const entries = [
    { timeframe: 30, provenance: { asOf: '2026-12-12T08:00:00Z' } },
    { timeframe: 7, provenance: { asOf: '2026-12-12T09:00:00Z' } },
  ]

  it('reads the entry of the window the headline figures come from', () => {
    expect(headlineEntryAsOf(entries, '30d')).toBe('2026-12-12T08:00:00Z')
    expect(headlineEntryAsOf(entries, '7d')).toBe('2026-12-12T09:00:00Z')
  })

  it('defaults to the 90-day window and never borrows another window', () => {
    expect(headlineEntryAsOf(entries, undefined)).toBeUndefined()
    expect(headlineEntryAsOf(entries, '90d')).toBeUndefined()
    expect(headlineEntryAsOf(undefined, '30d')).toBeUndefined()
  })
})
