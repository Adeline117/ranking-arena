import { selectTopMovers, type MarketRow } from '../market-movers'

const row = (symbol: string, change24h: number, price = 1, marketCap = 1): MarketRow => ({
  id: symbol.toLowerCase(),
  symbol,
  price,
  change24h,
  marketCap,
})

describe('selectTopMovers (#823)', () => {
  it('sorts gainers strictly by change % and never counts 0% as a gain', () => {
    // Reproduces the live bug: MATIC +0.00% was listed before BTW +5.47%.
    const rows = [
      row('TRX', 0.81),
      row('BNB', 0.31),
      row('WIF', 0.04),
      row('MATIC', 0),
      row('BTW', 5.47),
      row('RAIN', 9.84),
    ]
    const { gainers } = selectTopMovers(rows)
    expect(gainers.map((r) => r.symbol)).toEqual(['RAIN', 'BTW', 'TRX', 'BNB', 'WIF'])
    expect(gainers.some((r) => r.symbol === 'MATIC')).toBe(false)
  })

  it('picks the largest drops from the whole table, not a fixed subset', () => {
    const rows = [
      row('NEAR', -5.36),
      row('PEPE', -2.98),
      row('ATOM', -2.92),
      row('INJ', -2.68),
      row('ADA', -2.6),
      row('ZEC', -8.67),
      row('RAIN', -10.01),
      row('USDT', -0.0),
    ]
    const { losers } = selectTopMovers(rows)
    expect(losers.map((r) => r.symbol)).toEqual(['RAIN', 'ZEC', 'NEAR', 'PEPE', 'ATOM'])
  })

  it('drops non-finite and non-positive-price rows and breaks ties by market cap', () => {
    const rows = [row('A', 2, 1, 10), row('B', 2, 1, 50), row('C', Number.NaN), row('D', 3, 0)]
    expect(selectTopMovers(rows).gainers.map((r) => r.symbol)).toEqual(['B', 'A'])
    expect(selectTopMovers(undefined)).toEqual({ gainers: [], losers: [] })
  })
})
