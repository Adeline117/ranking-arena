import {
  buildPublishedTraderCohort,
  finiteNumberOrNull,
  publishedTraderIdentity,
} from '../published-trader-cohort'

function publishedRow(row: Record<string, unknown>) {
  return {
    source: 'bybit',
    source_trader_id: 'trader-1',
    roi: 10,
    pnl: 100,
    rank: 1,
    arena_score: 80,
    win_rate: 60,
    avatar_url: null,
    max_drawdown: 5,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    season_id: '90D',
    ...row,
  }
}

describe('buildPublishedTraderCohort', () => {
  it('verifies a published row under its composite identity and its raw id', () => {
    const cohort = buildPublishedTraderCohort([publishedRow({})])
    const identity = publishedTraderIdentity('bybit', 'trader-1')

    expect(cohort.unavailable).toBe(false)
    expect(cohort.rawByIdentity.get(identity)).toBe(1)
    expect(cohort.verifiedByIdentity.get(identity)).toHaveLength(1)
    expect(cohort.verifiedByRawId.get('trader-1')).toHaveLength(1)
  })

  it('counts a row without a positive published rank as raw but not verified', () => {
    const cohort = buildPublishedTraderCohort([publishedRow({ rank: 0 })])
    const identity = publishedTraderIdentity('bybit', 'trader-1')

    expect(cohort.rawByIdentity.get(identity)).toBe(1)
    expect(cohort.verifiedByIdentity.get(identity)).toBeUndefined()
  })

  it('keeps two exchanges that reuse one trader id apart', () => {
    const cohort = buildPublishedTraderCohort([
      publishedRow({}),
      publishedRow({ source: 'hyperliquid', rank: 2 }),
    ])

    expect(
      cohort.verifiedByIdentity.get(publishedTraderIdentity('bybit', 'trader-1'))
    ).toHaveLength(1)
    expect(
      cohort.verifiedByIdentity.get(publishedTraderIdentity('hyperliquid', 'trader-1'))
    ).toHaveLength(1)
    expect(cohort.verifiedByRawId.get('trader-1')).toHaveLength(2)
  })

  it('reports an unavailable lookup without inventing rows', () => {
    const cohort = buildPublishedTraderCohort([], true)

    expect(cohort.unavailable).toBe(true)
    expect(cohort.verifiedByIdentity.size).toBe(0)
  })

  it('ignores non-array input and malformed rows', () => {
    expect(buildPublishedTraderCohort(null).rawByIdentity.size).toBe(0)
    expect(buildPublishedTraderCohort([null, 'x', { source: 'bybit' }]).rawByIdentity.size).toBe(0)
  })
})

describe('finiteNumberOrNull', () => {
  it('parses finite numbers and numeric strings, rejects the rest', () => {
    expect(finiteNumberOrNull(3)).toBe(3)
    expect(finiteNumberOrNull('4.5')).toBe(4.5)
    expect(finiteNumberOrNull('')).toBeNull()
    expect(finiteNumberOrNull(null)).toBeNull()
    expect(finiteNumberOrNull('abc')).toBeNull()
    expect(finiteNumberOrNull(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
