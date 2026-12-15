import { countPublicRankedTradersBySource } from '../public-ranked-source-counts'
import { fakePublicRankedCountClient } from '../testing/public-ranked-count-client'

type Client = Parameters<typeof countPublicRankedTradersBySource>[0]

describe('countPublicRankedTradersBySource', () => {
  it('counts a board larger than one PostgREST page without reading a row', async () => {
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures', 'bybit', 'okx_futures'],
      nonIdleBySource: { binance_futures: 2_600, bybit: 1_500, okx_futures: 0 },
    })

    const counts = await countPublicRankedTradersBySource(fake.client as unknown as Client, '90D')

    expect(counts?.total).toBe(4_100)
    // A served source with only idle rows is absent, not a zero.
    expect(Array.from(counts?.bySource.entries() ?? [])).toEqual([
      ['binance_futures', 2_600],
      ['bybit', 1_500],
    ])
    // The sealed reader is not installed; the view is counted, and the served
    // sources are read once before the counts and once after them.
    expect(fake.rpcCalls).toEqual([
      ['arena_published_source_rank_counts', { p_season_id: '90D' }],
      ['arena_visible_sources', { p_season_id: '90D' }],
      ['arena_visible_sources', { p_season_id: '90D' }],
    ])
    expect(new Set(fake.relations)).toEqual(new Set(['public_ranked_leaderboard']))
    for (const select of fake.selects) {
      expect(select).toEqual(['source_trader_id', { count: 'exact', head: true }])
    }
    for (const filter of fake.filters) {
      expect(filter).toEqual(
        expect.objectContaining({ season_id: '90D', idle_window: false, 'not:rank:is': null })
      )
    }
  })

  it('reads the sealed active counts (published - idle) without counting the view', async () => {
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures', 'bybit'],
      nonIdleBySource: { binance_futures: 1, bybit: 1 },
      sealedRows: [
        {
          source: 'binance_futures',
          published_rank_count: 5_000,
          idle_rank_count: 2_400,
          active_rank_count: 2_600,
          recorded_at: '2026-12-01T00:00:00Z',
        },
        {
          source: 'bybit',
          published_rank_count: 300,
          idle_rank_count: 300,
          active_rank_count: 0,
          recorded_at: '2026-12-01T00:00:00Z',
        },
      ],
    })

    const counts = await countPublicRankedTradersBySource(fake.client as unknown as Client, '30D')

    expect(counts?.total).toBe(2_600)
    // A source with only idle-window ranks is absent, as in the view count.
    expect(Array.from(counts?.bySource.entries() ?? [])).toEqual([['binance_futures', 2_600]])
    expect(fake.rpcCalls).toEqual([['arena_published_source_rank_counts', { p_season_id: '30D' }]])
    expect(fake.relations).toEqual([])
  })

  it('counts the view when the sealed counts have no idle record yet', async () => {
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures'],
      nonIdleBySource: { binance_futures: 7 },
      sealedRows: [
        {
          source: 'binance_futures',
          published_rank_count: 9,
          idle_rank_count: null,
          active_rank_count: null,
          recorded_at: '2026-12-01T00:00:00Z',
        },
      ],
    })

    const counts = await countPublicRankedTradersBySource(fake.client as unknown as Client, '90D')

    expect(counts?.total).toBe(7)
    expect(new Set(fake.relations)).toEqual(new Set(['public_ranked_leaderboard']))
  })

  it('is unknown when the per-source counts do not add up to the season total', async () => {
    // A row from a source the served list does not name.
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures'],
      nonIdleBySource: { binance_futures: 10 },
      total: 11,
    })

    await expect(
      countPublicRankedTradersBySource(fake.client as unknown as Client, '90D')
    ).resolves.toBeNull()
  })

  it('is unknown when the publication changed while counting, even if the sum still matches', async () => {
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures', 'bybit'],
      nonIdleBySource: { binance_futures: 10, bybit: 10 },
      recordedAtByCall: ['2026-11-27T00:00:00Z', '2026-11-27T01:00:00Z'],
    })

    await expect(
      countPublicRankedTradersBySource(fake.client as unknown as Client, '90D')
    ).resolves.toBeNull()
  })

  it.each([
    ['the served-source read', { rpcError: true }],
    ['the season count', { failCountFor: ['total'] }],
    ['one source count', { failCountFor: ['bybit'] }],
  ])('is unknown when %s fails', async (_label, failure) => {
    const fake = fakePublicRankedCountClient({
      served: ['binance_futures', 'bybit'],
      nonIdleBySource: { binance_futures: 3, bybit: 2 },
      ...failure,
    })

    await expect(
      countPublicRankedTradersBySource(fake.client as unknown as Client, '90D')
    ).resolves.toBeNull()
  })
})
