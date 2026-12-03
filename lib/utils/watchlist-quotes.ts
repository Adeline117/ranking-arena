/**
 * Watchlist sidebar quotes — selected from the SAME spot dataset the /market
 * page renders (/api/market/spot), so one coin can never show two different
 * "current" prices on the site (#873).
 *
 * A watched coin that the spot dataset does not carry is kept as a row with
 * null price/change (rendered as "—") instead of being priced from a second
 * provider.
 */

export interface WatchlistCoinOption {
  id: string
  symbol: string
}

export interface WatchlistSpotCoin {
  id: string
  symbol: string
  price?: number | null
  change24h?: number | null
}

export interface WatchlistQuote {
  id: string
  symbol: string
  price: number | null
  change24h: number | null
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function selectWatchlistQuotes(
  watchIds: readonly string[],
  options: readonly WatchlistCoinOption[],
  spotCoins: readonly WatchlistSpotCoin[] | null | undefined
): WatchlistQuote[] {
  const coins = Array.isArray(spotCoins) ? spotCoins : []
  const byId = new Map<string, WatchlistSpotCoin>()
  for (const coin of coins) {
    if (coin && typeof coin.id === 'string' && !byId.has(coin.id)) byId.set(coin.id, coin)
  }
  const quotes: WatchlistQuote[] = []
  for (const id of watchIds) {
    const option = options.find((o) => o.id === id)
    if (!option) continue
    const spot = byId.get(id)
    const rawPrice = finiteOrNull(spot?.price)
    // A non-positive price is not a quote.
    const price = rawPrice != null && rawPrice > 0 ? rawPrice : null
    quotes.push({
      id,
      symbol: option.symbol,
      price,
      change24h: price != null ? finiteOrNull(spot?.change24h) : null,
    })
  }
  return quotes
}
