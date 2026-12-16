/**
 * 市场页的单一行情源(#823)。
 *
 * 涨跌 Top5 与币种大表必须读同一批行:先把实时价格覆盖到现货行上
 * (mergeRealtimePrices),再从这批行里按 24h 涨跌幅严格排序选出 Top5
 * (selectTopMovers)。此前 Top5 读另一个 25 币固定列表的接口再用现货补位,
 * 补位行不参与重排,导致 +0.00% 排在 +9.84% 前、跌幅更大的币被漏掉、
 * 同币价格与大表不一致。
 */

export interface MarketRow {
  id: string
  symbol: string
  price: number | null
  change24h: number | null
  marketCap: number | null
}

/** A row selectTopMovers kept: price and 24h change are finite. */
export type MoverRow<T extends MarketRow> = T & { price: number; change24h: number }

export interface RealtimeQuote {
  price?: number | null
  change24h?: number | null
}

function finite(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n)
}

/** 把实时报价覆盖到现货行上;按大写 symbol 匹配,缺失或非有限值保留原值。 */
export function mergeRealtimePrices<T extends MarketRow>(
  rows: readonly T[],
  quotes: Readonly<Record<string, RealtimeQuote | undefined>>
): T[] {
  return rows.map((row) => {
    const rt = quotes[row.symbol.toUpperCase()]
    if (!rt) return row
    const price = finite(rt.price) ? rt.price : row.price
    const change24h = finite(rt.change24h) ? rt.change24h : row.change24h
    if (price === row.price && change24h === row.change24h) return row
    return { ...row, price, change24h }
  })
}

/**
 * 从同一批行里选涨幅/跌幅 Top N。
 * - 涨幅榜只收 change24h > 0,按涨幅从大到小;跌幅榜只收 < 0,按跌幅从大到小。
 * - 0% 与非有限值两边都不收(+0.00% 不算上涨)。
 * - 同涨跌幅时按市值从大到小,保证结果稳定。
 */
export function selectTopMovers<T extends MarketRow>(
  rows: readonly T[] | undefined,
  limit = 5
): { gainers: MoverRow<T>[]; losers: MoverRow<T>[] } {
  const valid = (rows ?? []).filter(
    (r): r is MoverRow<T> => finite(r.change24h) && finite(r.price) && r.price > 0
  )
  const byCap = (a: T, b: T) => (b.marketCap || 0) - (a.marketCap || 0)
  const gainers = valid
    .filter((r) => r.change24h > 0)
    .sort((a, b) => b.change24h - a.change24h || byCap(a, b))
    .slice(0, limit)
  const losers = valid
    .filter((r) => r.change24h < 0)
    .sort((a, b) => a.change24h - b.change24h || byCap(a, b))
    .slice(0, limit)
  return { gainers, losers }
}
