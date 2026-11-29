/**
 * #584: bitget_cfd ranks one row per trader. The trader page says so when the
 * trader has more than one portfolio; the count comes from the kept row's
 * stats extras (`merged_portfolio_count` = OTHER portfolios merged away).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { getPublicFirstScreen } from '@/lib/data/serving/first-screen'
import {
  fetchRankedPortfolioCounts,
  portfolioCountFromStatsExtras,
} from '@/lib/data/serving/ranked-portfolio'
import { fetchPublicProfileRankingRows } from '@/lib/data/trader/public-profile-ranking'

jest.mock('@/lib/data/trader/public-profile-ranking', () => ({
  ...jest.requireActual('@/lib/data/trader/public-profile-ranking'),
  fetchPublicProfileRankingRows: jest.fn(),
}))
jest.mock('@/lib/logger', () => {
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }
  return { __esModule: true, default: logger, logger }
})

const cohortMock = fetchPublicProfileRankingRows as jest.MockedFunction<
  typeof fetchPublicProfileRankingRows
>

type RpcArgs = { p_source: string; p_trader: string; p_timeframe?: number }
type RpcResult = { data: unknown; error: { message: string; code?: string } | null }

/** Mirrors the PostgREST builder: awaitable, and `.abortSignal()` returns it. */
function fakeSupabase(handler: (fn: string, args: RpcArgs) => RpcResult | Promise<RpcResult>) {
  const signals: AbortSignal[] = []
  const rpc = jest.fn((fn: string, args: RpcArgs) => {
    const result = Promise.resolve().then(() => handler(fn, args))
    const builder = {
      abortSignal(signal: AbortSignal) {
        signals.push(signal)
        return builder
      },
      then: result.then.bind(result),
    }
    return builder
  })
  return { client: { rpc } as unknown as SupabaseClient, rpc, signals }
}

function firstScreenRpc(source: string, timeframes: number[]): RpcResult {
  return {
    data: {
      source,
      exchangeTraderId: 'uid-1',
      nickname: 'Alice',
      entries: timeframes.map((timeframe) => ({
        timeframe,
        headlineWinRate: null,
        extras: {},
        asOf: '2026-11-28T00:00:00.000Z',
      })),
    },
    error: null,
  }
}

function coreRpc(mergedByTimeframe: Record<number, unknown>, args: RpcArgs): RpcResult {
  const timeframe = args.p_timeframe ?? -1
  if (!(timeframe in mergedByTimeframe)) return { data: null, error: null }
  return {
    data: {
      timeframe,
      stats: { roi: 999 },
      extras: { merged_portfolio_count: mergedByTimeframe[timeframe], sortino: 4 },
      series: {},
    },
    error: null,
  }
}

function rankedCohort(periods: string[]) {
  return {
    rows: periods.map((season_id, index) => ({
      season_id,
      rank: index + 1,
      roi: 12.5,
      win_rate: 60,
      max_drawdown: 10,
    })),
    rankingVisibility: 'verified',
    rankingVisibilityReason: null,
  } as unknown as Awaited<ReturnType<typeof fetchPublicProfileRankingRows>>
}

describe('portfolioCountFromStatsExtras', () => {
  it('counts the kept portfolio plus the merged ones', () => {
    expect(portfolioCountFromStatsExtras({ merged_portfolio_count: 1 })).toBe(2)
    expect(portfolioCountFromStatsExtras({ merged_portfolio_count: 3 })).toBe(4)
  })

  it.each([
    ['a single-portfolio trader', { merged_portfolio_count: 0 }],
    ['no merge record', { sortino: 2 }],
    ['a text count', { merged_portfolio_count: '1' }],
    ['a fractional count', { merged_portfolio_count: 1.5 }],
    ['a negative count', { merged_portfolio_count: -1 }],
    ['an implausible count', { merged_portfolio_count: 5000 }],
    ['null', null],
    ['an array', [1]],
  ])('is null for %s', (_case, extras) => {
    expect(portfolioCountFromStatsExtras(extras)).toBeNull()
  })
})

describe('fetchRankedPortfolioCounts', () => {
  it('reads each timeframe of a portfolio-merging source and returns only proven counts', async () => {
    const { client, rpc } = fakeSupabase((_fn, args) => coreRpc({ 7: 0, 30: 1, 90: 2 }, args))

    const counts = await fetchRankedPortfolioCounts(client, 'bitget_cfd', 'uid-1')

    expect([...counts.entries()].sort()).toEqual([
      [30, 2],
      [90, 3],
    ])
    expect(rpc).toHaveBeenCalledTimes(3)
    expect(rpc).toHaveBeenCalledWith('arena_core_modules', {
      p_source: 'bitget_cfd',
      p_trader: 'uid-1',
      p_timeframe: 30,
    })
  })

  it('does not query sources that rank one row per portfolio', async () => {
    const { client, rpc } = fakeSupabase(() => ({ data: null, error: null }))

    const counts = await fetchRankedPortfolioCounts(client, 'binance_futures', 'p-1')

    expect(counts.size).toBe(0)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('gives up on reads slower than the deadline, keeps the ones that arrived, and aborts the rest', async () => {
    const { client, signals } = fakeSupabase((_fn, args) =>
      args.p_timeframe === 90 ? new Promise<RpcResult>(() => {}) : coreRpc({ 7: 1, 30: 2 }, args)
    )

    const started = Date.now()
    const counts = await fetchRankedPortfolioCounts(client, 'bitget_cfd', 'uid-1', [7, 30, 90], 40)

    expect(Date.now() - started).toBeLessThan(1_000)
    expect(new Map(counts)).toEqual(
      new Map([
        [7, 2],
        [30, 3],
      ])
    )
    expect(signals).toHaveLength(3)
    expect(signals.every((signal) => signal.aborted)).toBe(true)
  })

  it('yields no count when the read fails', async () => {
    const { client } = fakeSupabase(() => ({
      data: null,
      error: { message: 'function does not exist', code: 'PGRST202' },
    }))

    const counts = await fetchRankedPortfolioCounts(client, 'bitget_cfd', 'uid-1')

    expect(counts.size).toBe(0)
  })
})

describe('getPublicFirstScreen portfolio disclosure', () => {
  beforeEach(() => cohortMock.mockReset())

  it('attaches the portfolio count to ranked periods only, and nothing else from the stats row', async () => {
    cohortMock.mockResolvedValue(rankedCohort(['30D', '90D']))
    const { client } = fakeSupabase((fn, args) =>
      fn === 'arena_first_screen'
        ? firstScreenRpc('bitget_cfd', [7, 30, 90])
        : coreRpc({ 7: 1, 30: 1, 90: 0 }, args)
    )

    const firstScreen = await getPublicFirstScreen(client, 'bitget_cfd', 'uid-1')
    const byTimeframe = new Map(firstScreen?.entries.map((entry) => [entry.timeframe, entry]))

    // 30D: ranked, two portfolios → disclosed.
    expect(byTimeframe.get(30)?.extras).toEqual({
      win_rate: 60,
      mdd: 10,
      ranked_portfolio_count: 2,
    })
    // 90D: ranked, one portfolio → nothing.
    expect(byTimeframe.get(90)?.extras).toEqual({ win_rate: 60, mdd: 10 })
    // 7D: two portfolios but no published rank → no row to explain.
    expect(byTimeframe.get(7)?.rank).toBeNull()
    expect(byTimeframe.get(7)?.extras).toEqual({})
  })

  it('leaves other sources untouched and does not read their stats row', async () => {
    cohortMock.mockResolvedValue(rankedCohort(['90D']))
    const { client, rpc } = fakeSupabase((fn) =>
      fn === 'arena_first_screen'
        ? firstScreenRpc('binance_futures', [90])
        : { data: { extras: { merged_portfolio_count: 4 } }, error: null }
    )

    const firstScreen = await getPublicFirstScreen(client, 'binance_futures', 'uid-1')

    expect(firstScreen?.entries[0].extras).toEqual({ win_rate: 60, mdd: 10 })
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(['arena_first_screen'])
  })

  it('still returns the first screen when the count read throws', async () => {
    cohortMock.mockResolvedValue(rankedCohort(['90D']))
    const { client } = fakeSupabase((fn) => {
      if (fn === 'arena_first_screen') return firstScreenRpc('bitget_cfd', [90])
      throw new Error('network down')
    })

    const firstScreen = await getPublicFirstScreen(client, 'bitget_cfd', 'uid-1')

    expect(firstScreen?.entries[0].rank).toBe(1)
    expect(firstScreen?.entries[0].extras).toEqual({ win_rate: 60, mdd: 10 })
  })
})
