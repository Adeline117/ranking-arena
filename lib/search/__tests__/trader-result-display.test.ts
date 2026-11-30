import { exchangeLandingHref, localizeTraderSubtitle } from '../trader-result-display'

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
