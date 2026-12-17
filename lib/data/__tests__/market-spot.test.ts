jest.mock('@/lib/cache/redis-layer', () => ({
  // Run the fetcher directly: these tests cover the provider chain, not caching.
  tieredGetOrSet: jest.fn((_key: string, fetcher: () => Promise<unknown>) => fetcher()),
}))

import { getSpotSnapshot } from '../market-spot'

const coingeckoRow = {
  id: 'bitcoin',
  symbol: 'btc',
  name: 'Bitcoin',
  image: 'https://assets.coingecko.com/coins/images/1/large/bitcoin.png',
  current_price: 50000,
  price_change_percentage_24h: 2,
  market_cap: 1e12,
  market_cap_rank: 1,
}
const binanceTicker = {
  symbol: 'BTCUSDT',
  lastPrice: '49900',
  priceChangePercent: '1.5',
  highPrice: '51000',
  lowPrice: '49000',
  volume: '10',
  quoteVolume: '500000',
}

const respond = (body: unknown, ok = true) =>
  Promise.resolve({ ok, status: ok ? 200 : 502, json: () => Promise.resolve(body) } as Response)

describe('getSpotSnapshot', () => {
  const fetchMock = jest.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  it('reads CoinGecko and stamps the snapshot with its fetch time', async () => {
    fetchMock.mockImplementation(() => respond([coingeckoRow]))
    const snapshot = await getSpotSnapshot()
    expect(snapshot.coins).toEqual([
      expect.objectContaining({ id: 'bitcoin', symbol: 'BTC', price: 50000, marketCap: 1e12 }),
    ])
    expect(snapshot.fetchedAt).toBeGreaterThan(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to Binance when CoinGecko fails or returns nothing', async () => {
    for (const first of [respond(null, false), respond([])]) {
      fetchMock.mockReset()
      fetchMock
        .mockImplementationOnce(() => first)
        .mockImplementationOnce(() => respond([binanceTicker]))
      const snapshot = await getSpotSnapshot()
      expect(snapshot.coins).toEqual([
        expect.objectContaining({ id: 'bitcoin', price: 49900, marketCap: null, image: null }),
      ])
    }
  })

  it('throws instead of returning an empty market when every provider fails', async () => {
    fetchMock
      .mockImplementationOnce(() => respond(null, false))
      .mockImplementationOnce(() => respond([]))
    await expect(getSpotSnapshot()).rejects.toThrow('No spot market provider returned coins')
  })
})
