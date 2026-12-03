import {
  formatWeeklyRange,
  formatWeeklySnapshotSpan,
  formatWeeklyWinRate,
  isWeeklyPodiumEligible,
  isWeeklyRoiCapped,
  isOfficialWeekCurrent,
  isWeeklyRoiContradictory,
  weeklyTraderHref,
} from './weekly-format'
import { formatPnlWithUnit, formatROI } from '@/lib/utils/format'

describe('weekly ranking display formatting', () => {
  it('uses deterministic number formatting instead of the host locale', () => {
    expect(formatWeeklyWinRate(60.52)).toBe('60.5%')
    // #875: whole win rates keep ".0" so "64%" never sits next to "58.3%".
    expect(formatWeeklyWinRate(64)).toBe('64.0%')
    expect(formatWeeklyWinRate(58.3)).toBe('58.3%')
    expect(formatWeeklyWinRate(0)).toBe('0.0%')
    expect(formatWeeklyWinRate(100)).toBe('100.0%')
    expect(formatWeeklyWinRate(null)).toBe('—')
  })

  it('shows weekly ROI and PnL with the site-wide rule (#826)', () => {
    // Was "+2,241.86%" here while the homepage showed "+1178%" for the same scale.
    expect(formatROI(2241.86)).toBe('+2,242%')
    expect(formatROI(93.55)).toBe('+93.6%')
    expect(formatPnlWithUnit(12_345, 'USDT')).toBe('+12.3K USDT')
    expect(formatPnlWithUnit(350.94, 'USDT')).toBe('+350.94 USDT')
  })

  it('keeps the UTC week boundary stable across equivalent offsets', () => {
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'en')).toBe('Jul 10 – Jul 16')
    expect(formatWeeklyRange('2026-07-15T17:30:00-07:00', 'en')).toBe('Jul 10 – Jul 16')
  })

  it('uses an explicit locale for every supported app language', () => {
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'zh')).toBe('7月10日 – 7月16日')
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'ja')).toBe('7月10日 – 7月16日')
    expect(formatWeeklyRange('2026-07-16T00:30:00Z', 'ko')).toBe('7월 10일 – 7월 16일')
  })

  it('rejects a missing or invalid snapshot timestamp', () => {
    expect(formatWeeklyRange(null, 'en')).toBeNull()
    expect(formatWeeklyRange('not-a-date', 'en')).toBeNull()
  })

  it('keeps the complete exchange-account identity in weekly trader links', () => {
    expect(weeklyTraderHref('shared/id', 'bybit futures')).toBe(
      '/trader/shared%2Fid?platform=bybit%20futures'
    )
    expect(weeklyTraderHref('shared-id', 'binance_futures')).not.toBe(
      weeklyTraderHref('shared-id', 'bybit_futures')
    )
  })
})

describe('weekly podium eligibility (#785)', () => {
  it('reads a ROI at or above 10,000% as capped', () => {
    expect(isWeeklyRoiCapped(10_000)).toBe(true)
    expect(isWeeklyRoiCapped(12_345)).toBe(true)
    expect(isWeeklyRoiCapped(9_999.99)).toBe(false)
    expect(isWeeklyRoiCapped(Number.NaN)).toBe(false)
  })

  it('needs ROI below the cap and a known PnL of at least $1,000', () => {
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: 1_000 } })).toBe(true)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: 999.99 } })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 10_000, pnl: { value: 50_000 } })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: null })).toBe(false)
    expect(isWeeklyPodiumEligible({ roi: 500, pnl: { value: Number.NaN } })).toBe(false)
    // #821: a negative ROI cannot pair with a profit, whatever its size.
    expect(isWeeklyPodiumEligible({ roi: -5, pnl: { value: 2_000 } })).toBe(false)
  })
})

describe('weekly ROI/PnL contradiction (#821)', () => {
  it('flags a week whose ROI and PnL have opposite signs', () => {
    expect(isWeeklyRoiContradictory({ roi: 10_000, pnl: { value: -14_100 } })).toBe(true)
    expect(isWeeklyRoiContradictory({ roi: 996.62, pnl: { value: -10.6 } })).toBe(true)
    expect(isWeeklyRoiContradictory({ roi: -5, pnl: { value: 2_000 } })).toBe(true)
  })

  it('keeps same-sign, zero and unknown-PnL weeks', () => {
    expect(isWeeklyRoiContradictory({ roi: 10_000, pnl: { value: 3_400 } })).toBe(false)
    expect(isWeeklyRoiContradictory({ roi: 120, pnl: { value: 0 } })).toBe(false)
    expect(isWeeklyRoiContradictory({ roi: 120, pnl: null })).toBe(false)
  })
})

describe('isOfficialWeekCurrent (#873)', () => {
  const at = (iso: string) => Date.parse(iso)

  it('is current during the contest week and through its last day', () => {
    const week = { endDate: '2026-12-06' }
    expect(isOfficialWeekCurrent(week, at('2026-12-03T12:00:00Z'))).toBe(true)
    expect(isOfficialWeekCurrent(week, at('2026-12-06T23:59:59Z'))).toBe(true)
  })

  it('allows one day of timezone grace, then expires', () => {
    const week = { endDate: '2026-12-06' }
    expect(isOfficialWeekCurrent(week, at('2026-12-07T23:00:00Z'))).toBe(true)
    expect(isOfficialWeekCurrent(week, at('2026-12-08T00:00:01Z'))).toBe(false)
  })

  it('expires the week the live page kept showing (2026 W27 on 2026-12-03)', () => {
    expect(isOfficialWeekCurrent({ endDate: '2026-07-05' }, at('2026-12-03T00:00:00Z'))).toBe(false)
  })

  it('treats an unreadable end date as expired rather than current', () => {
    const now = at('2026-12-03T00:00:00Z')
    expect(isOfficialWeekCurrent({ endDate: '' }, now)).toBe(false)
    expect(isOfficialWeekCurrent({ endDate: 'next week' }, now)).toBe(false)
    expect(isOfficialWeekCurrent({ endDate: '2026-13-45' }, now)).toBe(false)
    expect(isOfficialWeekCurrent({ endDate: '2026-12-06' }, Number.NaN)).toBe(false)
  })
})

describe('formatWeeklySnapshotSpan (#873)', () => {
  it('states the oldest and newest source snapshot in absolute UTC', () => {
    expect(
      formatWeeklySnapshotSpan([
        '2026-12-02T08:57:13.000Z',
        '2026-12-02T12:10:00+08:00',
        '2026-12-02T10:01:59.000Z',
      ])
    ).toEqual({ oldest: '2026-12-02 04:10', newest: '2026-12-02 10:01', single: false })
  })

  it('collapses to one time when every source shares the same minute', () => {
    expect(
      formatWeeklySnapshotSpan(['2026-12-02T08:57:13.000Z', '2026-12-02T08:57:40.000Z'])
    ).toEqual({ oldest: '2026-12-02 08:57', newest: '2026-12-02 08:57', single: true })
  })

  it('states nothing when no snapshot time is readable', () => {
    expect(formatWeeklySnapshotSpan([])).toBeNull()
    expect(formatWeeklySnapshotSpan([null, undefined, 'not a date'])).toBeNull()
  })
})
