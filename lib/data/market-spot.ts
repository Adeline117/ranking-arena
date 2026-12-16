/**
 * Spot market snapshot (top coins by market cap) — the one fetch chain behind
 * both the /market first screen and GET /api/market/spot, under one cache key.
 * Providers: CoinGecko /coins/markets, falling back to the Binance public
 * 24h ticker (no images, market caps or 1h/7d changes).
 */

import { z } from 'zod'
import { tieredGetOrSet } from '@/lib/cache/redis-layer'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('market-spot')

export interface SpotSnapshot {
  coins: SpotCoin[]
  /** Epoch ms when the providers were read; travels with the cached value. */
  fetchedAt: number
}

/**
 * Cached snapshot. Throws when every provider fails or returns nothing, so a
 * failure is never cached or served as an empty market.
 */
export function getSpotSnapshot(): Promise<SpotSnapshot> {
  return tieredGetOrSet(
    // v2: the cached value changed from a bare array to { coins, fetchedAt }.
    'api:market:spot:top100:v2',
    async () => {
      let coins: SpotCoin[] = []
      try {
        coins = await fetchFromCoinGecko()
      } catch (e) {
        logger.warn('CoinGecko failed, falling back to Binance', {
          error: e instanceof Error ? e.message : String(e),
        })
      }
      if (coins.length === 0) coins = await fetchFromBinance()
      if (coins.length === 0) throw new Error('No spot market provider returned coins')
      return { coins, fetchedAt: Date.now() }
    },
    'hot', // Redis 5min, memory 1min
    ['market', 'spot']
  )
}

// Validates the external data boundary before we transform and cache it.
// Intentionally lenient (nullable/optional on non-critical fields, passthrough)
// to avoid failing on minor CoinGecko API changes.
const CoinGeckoMarketEntrySchema = z
  .object({
    id: z.string(),
    symbol: z.string(),
    name: z.string(),
    image: z.string().nullable().optional(),
    current_price: z.number().nullable(),
    price_change_percentage_24h: z.number().nullable().optional(),
    price_change_percentage_1h_in_currency: z.number().nullable().optional(),
    price_change_percentage_7d_in_currency: z.number().nullable().optional(),
    high_24h: z.number().nullable().optional(),
    low_24h: z.number().nullable().optional(),
    total_volume: z.number().nullable().optional(),
    market_cap: z.number().nullable().optional(),
    market_cap_rank: z.number().nullable().optional(),
  })
  .passthrough()

const CoinGeckoMarketsResponseSchema = z.array(CoinGeckoMarketEntrySchema)

/**
 * Validate CoinGecko response. On failure, log a warning and return
 * the original data (graceful degradation).
 */
function validateCoinGeckoResponse<T>(schema: z.ZodType<T>, data: unknown, context: string): T {
  const result = schema.safeParse(data)
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ')
    logger.warn(`[${context}] CoinGecko response validation warning: ${issues}`)
    return data as T
  }
  return result.data
}

// Top 25 coins by market cap with Binance symbol mapping
const BINANCE_SYMBOLS = [
  { symbol: 'BTC', binance: 'BTCUSDT', id: 'bitcoin', name: 'Bitcoin' },
  { symbol: 'ETH', binance: 'ETHUSDT', id: 'ethereum', name: 'Ethereum' },
  { symbol: 'BNB', binance: 'BNBUSDT', id: 'binancecoin', name: 'BNB' },
  { symbol: 'SOL', binance: 'SOLUSDT', id: 'solana', name: 'Solana' },
  { symbol: 'XRP', binance: 'XRPUSDT', id: 'ripple', name: 'XRP' },
  { symbol: 'DOGE', binance: 'DOGEUSDT', id: 'dogecoin', name: 'Dogecoin' },
  { symbol: 'ADA', binance: 'ADAUSDT', id: 'cardano', name: 'Cardano' },
  { symbol: 'AVAX', binance: 'AVAXUSDT', id: 'avalanche-2', name: 'Avalanche' },
  { symbol: 'TRX', binance: 'TRXUSDT', id: 'tron', name: 'TRON' },
  { symbol: 'LINK', binance: 'LINKUSDT', id: 'chainlink', name: 'Chainlink' },
  { symbol: 'DOT', binance: 'DOTUSDT', id: 'polkadot', name: 'Polkadot' },
  { symbol: 'SHIB', binance: 'SHIBUSDT', id: 'shiba-inu', name: 'Shiba Inu' },
  { symbol: 'SUI', binance: 'SUIUSDT', id: 'sui', name: 'Sui' },
  { symbol: 'NEAR', binance: 'NEARUSDT', id: 'near', name: 'NEAR Protocol' },
  { symbol: 'APT', binance: 'APTUSDT', id: 'aptos', name: 'Aptos' },
  { symbol: 'UNI', binance: 'UNIUSDT', id: 'uniswap', name: 'Uniswap' },
  { symbol: 'ATOM', binance: 'ATOMUSDT', id: 'cosmos', name: 'Cosmos' },
  { symbol: 'ARB', binance: 'ARBUSDT', id: 'arbitrum', name: 'Arbitrum' },
  { symbol: 'OP', binance: 'OPUSDT', id: 'optimism', name: 'Optimism' },
  { symbol: 'INJ', binance: 'INJUSDT', id: 'injective-protocol', name: 'Injective' },
  { symbol: 'PEPE', binance: 'PEPEUSDT', id: 'pepe', name: 'Pepe' },
  { symbol: 'FIL', binance: 'FILUSDT', id: 'filecoin', name: 'Filecoin' },
  { symbol: 'RENDER', binance: 'RENDERUSDT', id: 'render-token', name: 'Render' },
  { symbol: 'POL', binance: 'POLUSDT', id: 'matic-network', name: 'Polygon' },
  { symbol: 'WIF', binance: 'WIFUSDT', id: 'dogwifcoin', name: 'dogwifhat' },
]

export interface SpotCoin {
  id: string
  symbol: string
  name: string
  image: string | null
  price: number | null
  change1h: number | null
  change24h: number | null
  change7d: number | null
  high24h: number | null
  low24h: number | null
  volume24h: number | null
  marketCap: number | null
  rank: number | null
}

async function fetchFromCoinGecko(): Promise<SpotCoin[]> {
  const perPage = 100
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${perPage}&page=1&sparkline=false&price_change_percentage=1h,24h,7d`

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 8000)

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      next: { revalidate: 60 },
      signal: controller.signal,
    })
    clearTimeout(timeoutId)

    if (!res.ok) {
      throw new Error(`CoinGecko request failed: ${res.status}`)
    }

    const rawJson = await res.json()
    const raw = validateCoinGeckoResponse(CoinGeckoMarketsResponseSchema, rawJson, 'spot/top100')

    return raw.map((c) => ({
      id: c.id,
      symbol: (c.symbol as string).toUpperCase(),
      name: c.name,
      image:
        typeof c.image === 'string' ? c.image.replace('/large/', '/small/') : (c.image ?? null),
      price: c.current_price,
      change1h: c.price_change_percentage_1h_in_currency ?? null,
      change24h: c.price_change_percentage_24h ?? null,
      change7d: c.price_change_percentage_7d_in_currency ?? null,
      high24h: c.high_24h ?? null,
      low24h: c.low_24h ?? null,
      volume24h: c.total_volume ?? null,
      marketCap: c.market_cap ?? null,
      rank: c.market_cap_rank ?? null,
    }))
  } catch (e) {
    clearTimeout(timeoutId)
    throw e
  }
}

async function fetchFromBinance(): Promise<SpotCoin[]> {
  const symbols = BINANCE_SYMBOLS.map((s) => `"${s.binance}"`).join(',')
  const url = `https://api.binance.com/api/v3/ticker/24hr?symbols=[${encodeURIComponent(symbols)}]`

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 8000)

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    clearTimeout(timeoutId)

    if (!res.ok) {
      throw new Error(`Binance ticker API failed: ${res.status}`)
    }

    interface BinanceTicker {
      symbol: string
      lastPrice: string
      priceChangePercent: string
      highPrice: string
      lowPrice: string
      volume: string
      quoteVolume: string
    }

    const tickers = (await res.json()) as BinanceTicker[]

    const mapped: (SpotCoin | null)[] = tickers.map((t, idx) => {
      const meta = BINANCE_SYMBOLS.find((s) => s.binance === t.symbol)
      if (!meta) return null
      const price = parseFloat(t.lastPrice)
      const change24h = parseFloat(t.priceChangePercent)
      const coin: SpotCoin = {
        id: meta.id,
        symbol: meta.symbol,
        name: meta.name,
        image: null, // Binance doesn't provide images
        price: Number.isFinite(price) ? price : null,
        change1h: null,
        change24h: Number.isFinite(change24h) ? change24h : null,
        change7d: null,
        high24h: parseFloat(t.highPrice) || null,
        low24h: parseFloat(t.lowPrice) || null,
        volume24h: parseFloat(t.quoteVolume) || null,
        marketCap: null,
        rank: idx + 1,
      }
      return coin
    })
    return mapped.filter((c): c is SpotCoin => c !== null)
  } catch (e) {
    clearTimeout(timeoutId)
    throw e
  }
}
