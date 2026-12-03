import { selectWatchlistQuotes } from '../watchlist-quotes'

const options = [
  { id: 'bitcoin', symbol: 'BTC' },
  { id: 'ripple', symbol: 'XRP' },
  { id: 'wormhole', symbol: 'W' },
]

// The dataset /market renders (shape of /api/market/spot).
const spot = [
  { id: 'bitcoin', symbol: 'BTC', price: 55888, change24h: -6.88 },
  { id: 'ripple', symbol: 'XRP', price: 0.8994, change24h: -4.95 },
]

describe('selectWatchlistQuotes (#873)', () => {
  it('returns exactly the price and change the market page has for the coin', () => {
    expect(selectWatchlistQuotes(['bitcoin', 'ripple'], options, spot)).toEqual([
      { id: 'bitcoin', symbol: 'BTC', price: 55888, change24h: -6.88 },
      { id: 'ripple', symbol: 'XRP', price: 0.8994, change24h: -4.95 },
    ])
  })

  it('keeps a watched coin the dataset does not carry as an unpriced row', () => {
    expect(selectWatchlistQuotes(['wormhole', 'bitcoin'], options, spot)).toEqual([
      { id: 'wormhole', symbol: 'W', price: null, change24h: null },
      { id: 'bitcoin', symbol: 'BTC', price: 55888, change24h: -6.88 },
    ])
  })

  it('never turns a missing price or change into 0', () => {
    const quotes = selectWatchlistQuotes(['bitcoin', 'ripple'], options, [
      { id: 'bitcoin', symbol: 'BTC', price: 55888, change24h: null },
      { id: 'ripple', symbol: 'XRP', price: null, change24h: -4.95 },
    ])
    expect(quotes[0]).toMatchObject({ price: 55888, change24h: null })
    // No price → the change is not shown on its own either.
    expect(quotes[1]).toMatchObject({ price: null, change24h: null })
  })

  it('ignores unknown watch ids and tolerates a missing dataset', () => {
    expect(selectWatchlistQuotes(['nope'], options, spot)).toEqual([])
    expect(selectWatchlistQuotes(['bitcoin'], options, null)).toEqual([
      { id: 'bitcoin', symbol: 'BTC', price: null, change24h: null },
    ])
  })
})
