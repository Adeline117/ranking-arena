import type { VisibleLeaderboardSource } from '@/lib/data/visible-leaderboard-sources'
import {
  advancedFilterExchangeOptions,
  orderedVisiblePartners,
  sourceProductVariant,
} from '../exchange-partners'

function source(
  registrySlug: string,
  filterSource: string,
  traderCount: number,
  productType = 'futures'
): VisibleLeaderboardSource {
  return {
    registrySlug,
    filterSource,
    exchangeSlug: registrySlug.split('_')[0],
    exchangeName: registrySlug.split('_')[0],
    productType,
    traderCount,
    cacheUpdatedAt: '2026-07-16T07:00:00.000Z',
  }
}

describe('homepage visible exchange partners', () => {
  it('orders by current coverage and deduplicates the actual public filter source', () => {
    const partners = orderedVisiblePartners([
      source('gate_futures', 'gateio', 533),
      source('bybit_copytrade', 'bybit', 576),
      source('stale', 'retired', 0),
      source('bybit_duplicate', 'bybit', 10),
    ])

    expect(partners.map(({ registrySlug, filterSource }) => [registrySlug, filterSource])).toEqual([
      ['bybit_copytrade', 'bybit'],
      ['gate_futures', 'gateio'],
    ])
  })

  it('orders by active ranked traders, not by published rows with idle-window rows (#955 R-03)', () => {
    const partners = orderedVisiblePartners([
      { ...source('gate_futures', 'gateio', 900), activeTraderCount: 200 },
      { ...source('bybit_copytrade', 'bybit', 500), activeTraderCount: 450 },
    ])

    expect(partners.map(({ filterSource }) => filterSource)).toEqual(['bybit', 'gateio'])
  })

  it('keeps product surfaces honest, including bot and MT5 variants', () => {
    expect(sourceProductVariant(source('bitget_bots_futures', 'bitget_bots_futures', 20))).toBe(
      'bots-futures'
    )
    expect(sourceProductVariant(source('bitget_bots_spot', 'bitget_bots_spot', 20, 'spot'))).toBe(
      'bots-spot'
    )
    expect(sourceProductVariant(source('bybit_mt5', 'bybit_mt5', 20, 'cfd'))).toBe('mt5')
    expect(sourceProductVariant(source('gmx', 'gmx', 20, 'onchain'))).toBe('onchain')
  })
})

// R-06 (#1252): the advanced filter offers what the leaderboard publishes.
describe('advanced filter exchange options', () => {
  const t = (key: string) => key
  const fallback = (value: string) => `name:${value}`
  const acceptAll = () => true

  it('lists the published sources in strip order, keyed by their filter source', () => {
    const options = advancedFilterExchangeOptions(
      [
        source('gate_futures', 'gateio', 533),
        source('bybit_copytrade', 'bybit', 576),
        source('gtrade', 'gtrade', 25, 'onchain'),
      ],
      [],
      t,
      fallback,
      acceptAll
    )
    expect(options).toEqual([
      { value: 'bybit', label: 'bybit' },
      { value: 'gateio', label: 'gate' },
      { value: 'gtrade', label: 'gtrade' },
    ])
  })

  it('tells two boards of one exchange apart by product', () => {
    const options = advancedFilterExchangeOptions(
      [
        source('binance_futures', 'binance_futures', 900),
        source('binance_spot', 'binance_spot', 800, 'spot'),
      ],
      [],
      t,
      fallback
    )
    expect(options).toEqual([
      { value: 'binance_futures', label: 'binance · categoryFutures' },
      { value: 'binance_spot', label: 'binance · categorySpot' },
    ])
  })

  it('offers nothing that is not published, and no source without rows', () => {
    const options = advancedFilterExchangeOptions(
      [source('okx_web3_solana', 'okx_web3_solana', 0, 'onchain')],
      [],
      t,
      fallback
    )
    expect(options).toEqual([])
  })

  it('leaves out a published source the list request cannot filter by', () => {
    // The request builder drops a source key /api/traders would refuse; a chip
    // for it would stay selected over an unfiltered list.
    const options = advancedFilterExchangeOptions(
      [source('bybit_copytrade', 'bybit', 576), source('brand_new', 'brand_new_source', 40)],
      [],
      t,
      fallback
    )
    expect(options).toEqual([{ value: 'bybit', label: 'bybit' }])
  })

  it('keeps an already selected value listed so it can be switched off', () => {
    const options = advancedFilterExchangeOptions(
      [source('bybit_copytrade', 'bybit', 576)],
      ['bybit', 'bitmart_futures', ''],
      t,
      fallback
    )
    expect(options).toEqual([
      { value: 'bybit', label: 'bybit' },
      { value: 'bitmart_futures', label: 'name:bitmart_futures' },
    ])
  })
})
