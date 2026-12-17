jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}))

import { resolveTraderIdentity } from '../resolve-identity'

type Resp = { data?: unknown; error?: { message: string } | null }

function harness({
  serving = { data: null },
  publicRows = { data: [] },
}: {
  serving?: Resp
  publicRows?: Resp
}) {
  const query: Record<string, jest.Mock> = {}
  for (const method of ['select', 'or', 'eq', 'in', 'not']) {
    query[method] = jest.fn(() => query)
  }
  query.limit = jest.fn().mockResolvedValue({
    data: publicRows.data ?? [],
    error: publicRows.error ?? null,
  })
  const from = jest.fn((relation: string) => {
    if (relation === 'public_ranked_leaderboard') return query
    throw new Error(`Unexpected relation ${relation}`)
  })
  const rpc = jest.fn().mockResolvedValue({
    data: serving.data ?? null,
    error: serving.error ?? null,
  })
  return { supabase: { from, rpc } as never, from, rpc, query }
}

function servingRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'bybit',
    publicSource: 'bybit',
    fetchRegion: 'sg',
    exchangeTraderId: 'serving-id',
    nickname: 'New Trader',
    avatarMirrorUrl: 'https://example.test/mirror.png',
    avatarOriginUrl: null,
    ...overrides,
  }
}

function publishedRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'binance_futures',
    source_trader_id: 'legacy-id',
    handle: 'Legacy Trader',
    avatar_url: 'https://example.test/legacy.png',
    season_id: '90D',
    rank: 7,
    arena_score: 88,
    roi: 12.5,
    pnl: 5000,
    win_rate: 62,
    max_drawdown: 9,
    trades_count: 42,
    followers: 12,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    ...overrides,
  }
}

describe('resolveTraderIdentity', () => {
  it('resolves an unranked serving trader that is absent from the public leaderboard', async () => {
    const { supabase, rpc, from } = harness({ serving: { data: servingRow() } })

    await expect(resolveTraderIdentity(supabase, { handle: 'New Trader' })).resolves.toEqual({
      status: 'found',
      identity: {
        platform: 'bybit',
        traderKey: 'serving-id',
        handle: 'New Trader',
        avatarUrl: 'https://example.test/mirror.png',
      },
    })
    expect(rpc).toHaveBeenCalledWith('arena_resolve_trader', {
      p_handle: 'New Trader',
      p_source: null,
    })
    expect(from).not.toHaveBeenCalledWith('trader_sources')
    expect(from).not.toHaveBeenCalledWith('trader_profiles_v2')
  })

  it('names a serving trader by its public source alias', async () => {
    const { supabase } = harness({
      serving: { data: servingRow({ source: 'blofin_futures', publicSource: 'blofin' }) },
    })
    const result = await resolveTraderIdentity(supabase, { handle: 'serving-id' })
    expect(result).toMatchObject({ status: 'found', identity: { platform: 'blofin' } })
  })

  describe('a resolver that does not report publicSource', () => {
    // bybit_copytrade is published as `bybit`; the resolver accepts either name.
    function aliasHarness() {
      const h = harness({
        publicRows: {
          data: [publishedRow({ source: 'bybit', source_trader_id: 'alias-id', handle: 'Alias' })],
        },
      })
      h.rpc.mockImplementation(async (_name: string, args: { p_source: string | null }) => ({
        data:
          args.p_source === null || args.p_source === 'bybit' || args.p_source === 'bybit_copytrade'
            ? servingRow({
                source: 'bybit_copytrade',
                publicSource: undefined,
                exchangeTraderId: 'alias-id',
                nickname: 'Alias',
              })
            : null,
        error: null,
      }))
      return h
    }

    it('names the account by its public alias when requested by the slug', async () => {
      const { supabase } = aliasHarness()
      await expect(
        resolveTraderIdentity(supabase, { handle: 'alias-id', platform: 'bybit_copytrade' })
      ).resolves.toMatchObject({
        status: 'found',
        identity: { platform: 'bybit', traderKey: 'alias-id' },
      })
    })

    it('does not mistake its own published row for another identity', async () => {
      const { supabase } = aliasHarness()
      await expect(resolveTraderIdentity(supabase, { handle: 'Alias' })).resolves.toMatchObject({
        status: 'found',
        identity: { platform: 'bybit', traderKey: 'alias-id' },
      })
    })

    it('keeps the slug when no published source is confirmed as an alias', async () => {
      const { supabase, rpc } = aliasHarness()
      rpc.mockImplementation(async (_name: string, args: { p_source: string | null }) => ({
        data:
          args.p_source === 'bybit'
            ? null
            : servingRow({
                source: 'bybit_copytrade',
                publicSource: undefined,
                exchangeTraderId: 'alias-id',
              }),
        error: null,
      }))
      await expect(
        resolveTraderIdentity(supabase, { handle: 'alias-id', platform: 'bybit_copytrade' })
      ).resolves.toMatchObject({
        status: 'found',
        identity: { platform: 'bybit_copytrade', traderKey: 'alias-id' },
      })
    })
  })

  it('agrees when the serving trader is also the published identity', async () => {
    const { supabase } = harness({
      serving: {
        data: servingRow({
          source: 'binance_futures',
          publicSource: 'binance_futures',
          exchangeTraderId: 'legacy-id',
          nickname: 'Legacy Trader',
        }),
      },
      publicRows: { data: [publishedRow()] },
    })
    const result = await resolveTraderIdentity(supabase, { handle: 'Legacy Trader' })
    expect(result).toMatchObject({
      status: 'found',
      identity: { platform: 'binance_futures', traderKey: 'legacy-id' },
    })
  })

  it('does not resolve a handle shared by the serving match and another published identity', async () => {
    const { supabase } = harness({
      serving: { data: servingRow({ nickname: 'Legacy Trader' }) },
      publicRows: { data: [publishedRow()] },
    })
    await expect(resolveTraderIdentity(supabase, { handle: 'Legacy Trader' })).resolves.toEqual({
      status: 'ambiguous',
    })
  })

  it('does not resolve a handle shared by several published identities', async () => {
    const { supabase } = harness({
      publicRows: {
        data: [
          publishedRow({ source: 'binance_futures', source_trader_id: 'binance-id' }),
          publishedRow({ source: 'bybit', source_trader_id: 'bybit-id' }),
        ],
      },
    })
    await expect(resolveTraderIdentity(supabase, { handle: 'Legacy Trader' })).resolves.toEqual({
      status: 'ambiguous',
    })
  })

  it('narrows a shared handle with an explicit platform', async () => {
    const { supabase, query, rpc } = harness({
      publicRows: { data: [publishedRow({ source: 'bybit', source_trader_id: 'bybit-id' })] },
    })
    await expect(
      resolveTraderIdentity(supabase, { handle: 'Legacy Trader', platform: 'bybit' })
    ).resolves.toMatchObject({
      status: 'found',
      identity: { platform: 'bybit', traderKey: 'bybit-id' },
    })
    expect(query.eq).toHaveBeenCalledWith('source', 'bybit')
    expect(rpc).toHaveBeenCalledWith('arena_resolve_trader', {
      p_handle: 'Legacy Trader',
      p_source: 'bybit',
    })
  })

  it('fails closed when the candidate query reaches its sentinel row', async () => {
    const rows = Array.from({ length: 101 }, (_, i) =>
      publishedRow({ source_trader_id: `id-${i}`, handle: 'Common' })
    )
    const { supabase, query } = harness({ publicRows: { data: rows } })
    await expect(resolveTraderIdentity(supabase, { handle: 'Common' })).resolves.toEqual({
      status: 'ambiguous',
    })
    expect(query.limit).toHaveBeenCalledWith(101)
  })

  it('recovers a published-only identity and ignores an incomplete published row', async () => {
    const ok = harness({ publicRows: { data: [publishedRow()] } })
    await expect(
      resolveTraderIdentity(ok.supabase, { handle: 'legacy-id' })
    ).resolves.toMatchObject({
      status: 'found',
      identity: { platform: 'binance_futures', traderKey: 'legacy-id', handle: 'Legacy Trader' },
    })
    expect(ok.query.not).toHaveBeenCalledWith('rank', 'is', null)

    const partial = harness({
      publicRows: { data: [publishedRow({ score_completeness: 'partial' })] },
    })
    await expect(
      resolveTraderIdentity(partial.supabase, { handle: 'Legacy Trader' })
    ).resolves.toEqual({ status: 'not_found' })
  })

  it('reports a public leaderboard error as error, not not-found', async () => {
    const { supabase } = harness({ publicRows: { error: { message: 'timeout' } } })
    await expect(resolveTraderIdentity(supabase, { handle: 'x' })).resolves.toEqual({
      status: 'error',
    })
  })

  it('reports a serving resolver error as error, not not-found', async () => {
    const { supabase } = harness({ serving: { error: { message: 'boom' } } })
    await expect(resolveTraderIdentity(supabase, { handle: 'x' })).resolves.toEqual({
      status: 'error',
    })
  })

  it('keeps exact-match characters and lowercases ETH addresses', async () => {
    const { supabase, query, rpc } = harness({})
    await resolveTraderIdentity(supabase, { handle: 'crypto_king.v2' })
    expect(query.or).toHaveBeenCalledWith(
      'source_trader_id.eq.crypto_king.v2,handle.eq.crypto_king.v2'
    )

    const eth = '0x880Ac484a1743862989A441D6d867238c7AA311C'
    await resolveTraderIdentity(supabase, { handle: eth })
    expect(rpc).toHaveBeenLastCalledWith('arena_resolve_trader', {
      p_handle: eth.toLowerCase(),
      p_source: null,
    })
  })

  it('returns not_found when nothing matches', async () => {
    const { supabase } = harness({})
    await expect(resolveTraderIdentity(supabase, { handle: 'nobody' })).resolves.toEqual({
      status: 'not_found',
    })
  })
})
