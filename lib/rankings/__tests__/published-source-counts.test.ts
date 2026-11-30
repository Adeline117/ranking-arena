import { readPublishedActiveRankCounts } from '../published-source-counts'

function client(result: { data?: unknown; error?: { message: string } | null } | Error) {
  const rpc = jest.fn(async () => {
    if (result instanceof Error) throw result
    return { data: result.data ?? null, error: result.error ?? null }
  })
  return { client: { rpc } as never, rpc }
}

const row = (source: string, published: number, idle: number | null) => ({
  source,
  published_rank_count: published,
  idle_rank_count: idle,
  active_rank_count: idle === null ? null : published - idle,
  recorded_at: '2026-11-30T12:00:00Z',
})

describe('readPublishedActiveRankCounts (20261130122719)', () => {
  it('returns active = published - idle per served source', async () => {
    const { client: supabase, rpc } = client({
      data: [row('bybit', 1000, 275), row('blofin', 334, 0)],
    })
    const counts = await readPublishedActiveRankCounts(supabase, '90D')
    expect(rpc).toHaveBeenCalledWith('arena_published_source_rank_counts', { p_season_id: '90D' })
    expect(counts).toEqual(
      new Map([
        ['bybit', 725],
        ['blofin', 334],
      ])
    )
  })

  it('returns an empty map when the season serves no source', async () => {
    expect(await readPublishedActiveRankCounts(client({ data: [] }).client, '7D')).toEqual(
      new Map()
    )
  })

  it.each([
    ['the reader is not installed', { error: { message: 'Could not find the function' } }],
    [
      'the serving cohort has no idle record',
      { data: [row('bybit', 1000, 275), row('xt', 999, null)] },
    ],
    [
      'the counts do not add up',
      { data: [{ ...row('bybit', 1000, 275), active_rank_count: 700 }] },
    ],
    ['a source appears twice', { data: [row('bybit', 10, 1), row('bybit', 10, 1)] }],
    ['a count is negative', { data: [row('bybit', 10, 11)] }],
    ['the data is not an array', { data: { bybit: 1 } }],
  ])('returns null (count the view) when %s', async (_label, result) => {
    expect(await readPublishedActiveRankCounts(client(result).client, '90D')).toBeNull()
  })

  it('returns null when the call throws', async () => {
    expect(
      await readPublishedActiveRankCounts(client(new Error('network')).client, '90D')
    ).toBeNull()
  })
})
