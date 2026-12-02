import {
  disambiguateSameNameTraders,
  exchangeLandingHref,
  localizeTraderSubtitle,
} from '../trader-result-display'

describe('localizeTraderSubtitle', () => {
  it('replaces the trailing Score token with the locale label', () => {
    expect(localizeTraderSubtitle('Binance · #261 · +104.8% · Score 82', '评分')).toBe(
      'Binance · #261 · +104.8% · 评分 82'
    )
  })

  it('leaves a handle or exchange containing "Score" untouched', () => {
    expect(localizeTraderSubtitle('ScoreKeeper · #3', '评分')).toBe('ScoreKeeper · #3')
    expect(localizeTraderSubtitle('Binance', '评分')).toBe('Binance')
  })
})

describe('exchangeLandingHref', () => {
  it('builds the hyphenated exchange slug', () => {
    expect(exchangeLandingHref('binance_futures')).toBe('/exchange/binance-futures')
    expect(exchangeLandingHref('bybit')).toBe('/exchange/bybit')
  })
})

describe('disambiguateSameNameTraders', () => {
  it('appends the account-id tail only to handles that appear more than once', () => {
    const results = disambiguateSameNameTraders([
      {
        id: 'binance_futures:4794150057005208320',
        title: '@Btc星辰',
        subtitle: 'Binance · #151 · +114.6% · Score 73',
      },
      {
        id: 'binance_futures:4751838302089254401',
        title: '@Btc星辰',
        subtitle: 'Binance · #181 · +54.7% · Score 72',
      },
      { id: 'binance_futures:4938635337555355648', title: '@BTC 星辰', subtitle: 'Binance' },
      { id: 'binance_futures:4892870556182209281', title: '@Btc星辰同频', subtitle: 'Binance' },
    ])

    expect(results.map((result) => result.subtitle)).toEqual([
      'Binance · ID …208320 · #151 · +114.6% · Score 73',
      'Binance · ID …254401 · #181 · +54.7% · Score 72',
      'Binance · ID …355648',
      'Binance',
    ])
  })

  it('keeps short ids whole and leaves unique names untouched', () => {
    const results = disambiguateSameNameTraders([
      { id: 'gmx:abc', title: '@whale', subtitle: 'GMX' },
      { id: 'bybit:xyz', title: '@Whale' },
      { id: 'okx_futures:1', title: '@solo', subtitle: 'OKX' },
    ])

    expect(results.map((result) => result.subtitle)).toEqual(['GMX · ID abc', 'ID xyz', 'OKX'])
  })

  it('keeps the localized Score token replaceable after disambiguation', () => {
    const [first] = disambiguateSameNameTraders([
      { id: 'bybit:111111111', title: '@a', subtitle: 'Bybit · #1 · +1.0% · Score 70' },
      { id: 'bybit:222222222', title: '@a', subtitle: 'Bybit · #2 · +1.0% · Score 60' },
    ])
    expect(localizeTraderSubtitle(first.subtitle ?? '', '评分')).toBe(
      'Bybit · ID …111111 · #1 · +1.0% · 评分 70'
    )
  })

  it('keeps the id tail inside the visible start of a long subtitle', () => {
    // Both search views ellipsize the subtitle on one line; ~28 characters is
    // what survives on a narrow dropdown row.
    const VISIBLE_CHARS = 28
    const results = disambiguateSameNameTraders([
      {
        id: 'binance_futures:4794150057005208320',
        title: '@Btc星辰',
        subtitle: 'Binance · #2,283 · +12,345.6% · Score 73',
      },
      {
        id: 'binance_futures:4751838302089254401',
        title: '@Btc星辰',
        subtitle: 'Binance · #2,284 · +10,000.0% · Score 72',
      },
    ])
    for (const [index, tail] of ['…208320', '…254401'].entries()) {
      const subtitle = results[index].subtitle ?? ''
      expect(subtitle.indexOf(tail) + tail.length).toBeLessThanOrEqual(VISIBLE_CHARS)
    }
  })
})
