const mockCapabilities = jest.fn()
jest.mock('../cached-capabilities', () => ({
  getCachedSourceCapabilitiesWithin: () => mockCapabilities(),
}))

import { keepPublishedRows, readPublishedRankingSources } from '../exchange-rankings-public'
import type { ExchangeRankingRow, ExchangeRankings } from '../exchange-rankings'
import type { SourceCapability } from '../types'

function row(source: string): ExchangeRankingRow {
  return {
    source,
    exchangeSlug: source.split('_')[0],
    exchangeName: source,
    productType: 'futures',
    currency: 'USDT',
    rankedTraders: 100,
    medianRoi: 1,
    topDecileRoi: 10,
    pctProfitable: 50,
    copierPnl: null,
    botShare: null,
    provenance: { source, asOf: '2026-12-16T00:00:00.000Z', derived: false },
  }
}

const rankings = (timeframe: 7 | 30 | 90, sources: string[]): ExchangeRankings => ({
  nonLegacyCount: 20,
  timeframe,
  rows: sources.map(row),
})

const capability = (publicSource: string) => ({ publicSource }) as unknown as SourceCapability

function countRow(source: string, active: number) {
  return { source, published_rank_count: active, idle_rank_count: 0, active_rank_count: active }
}

function client(bySeason: Record<string, unknown>) {
  return {
    rpc: jest.fn(async (_fn: string, args: { p_season_id: string }) => bySeason[args.p_season_id]),
  } as never
}

const ROWS = ['binance_futures', 'btcc_futures', 'kucoin_futures', 'mexc_futures']

describe('exchange rankings keep only sources on the public ranking (#1391)', () => {
  beforeEach(() => {
    mockCapabilities.mockResolvedValue({
      binance_futures: capability('binance_futures'),
      btcc_futures: capability('btcc'),
      kucoin_futures: capability('kucoin'),
      mexc_futures: capability('mexc'),
    })
  })

  it('drops a delisted source and keeps each period to its own published sources', async () => {
    const published = await readPublishedRankingSources(
      client({
        '7D': { data: [countRow('binance_futures', 900), countRow('mexc', 0)], error: null },
        '30D': { data: [countRow('binance_futures', 1000), countRow('kucoin', 40)], error: null },
        '90D': { data: [countRow('binance_futures', 1200), countRow('mexc', 30)], error: null },
      })
    )

    // btcc has no published ranks (delisted): gone everywhere. The registry
    // slug is mapped to the public name (btcc_futures → btcc, mexc_futures → mexc).
    expect(keepPublishedRows(rankings(7, ROWS), published).rows.map((r) => r.source)).toEqual([
      'binance_futures',
    ])
    expect(keepPublishedRows(rankings(30, ROWS), published).rows.map((r) => r.source)).toEqual([
      'binance_futures',
      'kucoin_futures',
    ])
    expect(keepPublishedRows(rankings(90, ROWS), published).rows.map((r) => r.source)).toEqual([
      'binance_futures',
      'mexc_futures',
    ])
  })

  it("links each row to its own source page, not the exchange's futures page", async () => {
    mockCapabilities.mockResolvedValue({
      binance_futures: capability('binance_futures'),
      binance_spot: capability('binance_spot'),
      gate_cfd: capability('gate_cfd'),
      kucoin_futures: capability('kucoin'),
    })
    const all = {
      data: [
        countRow('binance_futures', 900),
        countRow('binance_spot', 300),
        countRow('gate_cfd', 50),
        countRow('kucoin', 40),
      ],
      error: null,
    }
    const published = await readPublishedRankingSources(
      client({ '7D': all, '30D': all, '90D': all })
    )

    const rows = keepPublishedRows(
      rankings(30, ['binance_futures', 'binance_spot', 'gate_cfd', 'kucoin_futures']),
      published
    ).rows
    expect(rows.map((r) => r.exchangeSlug)).toEqual([
      'binance-futures',
      'binance-spot',
      'gate-cfd',
      'kucoin',
    ])
  })

  it('keeps the original links when the mapping is unavailable', () => {
    const rows = keepPublishedRows(rankings(30, ['binance_spot']), null).rows
    expect(rows[0].exchangeSlug).toBe('binance')
  })

  it('lists every row when one published-count read fails', async () => {
    const published = await readPublishedRankingSources(
      client({
        '7D': { data: null, error: { message: 'timeout' } },
        '30D': { data: [countRow('binance_futures', 1000)], error: null },
        '90D': { data: [countRow('binance_futures', 1200)], error: null },
      })
    )

    expect(published).toBeNull()
    expect(keepPublishedRows(rankings(90, ROWS), published).rows).toHaveLength(ROWS.length)
  })

  it('lists every row when a count read stalls past the deadline', async () => {
    jest.useFakeTimers()
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    try {
      const stalled = { rpc: jest.fn(() => new Promise(() => {})) } as never
      const pending = readPublishedRankingSources(stalled)
      await jest.advanceTimersByTimeAsync(2_500)
      const published = await pending
      expect(published).toBeNull()
      expect(keepPublishedRows(rankings(90, ROWS), published).rows).toHaveLength(ROWS.length)
    } finally {
      consoleError.mockRestore()
      jest.useRealTimers()
    }
  })

  it('lists every row when the capability matrix is unavailable', async () => {
    mockCapabilities.mockResolvedValue({})
    const ok = { data: [countRow('binance_futures', 1)], error: null }
    const published = await readPublishedRankingSources(client({ '7D': ok, '30D': ok, '90D': ok }))

    expect(published).toBeNull()
    expect(keepPublishedRows(rankings(7, ROWS), published).rows).toHaveLength(ROWS.length)
  })
})
