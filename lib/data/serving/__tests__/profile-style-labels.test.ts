/**
 * #1621 PR-A: Bitget and HTX style labels live on the profile stats row and
 * reach the trader page through arena_core_modules (90D), which returns the
 * full extras only for a fresh row.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { getPublicFirstScreen } from '@/lib/data/serving/first-screen'
import {
  fetchProfileStyleLabels,
  profileStyleLabelsFromStatsExtras,
  sourceHasProfileStyleLabels,
} from '@/lib/data/serving/profile-style-labels'
import { fetchPublicProfileRankingRows } from '@/lib/data/trader/public-profile-ranking'
import { logger } from '@/lib/logger'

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

/** A fresh row: arena_core_modules returns the whole extras object. */
const freshCore = (extras: Record<string, unknown>): RpcResult => ({
  data: { timeframe: 90, stats: { roi: 12 }, extras, series: {} },
  error: null,
})

/** A stale row: only the allowlisted extras keys come back, no labels. */
const staleCore: RpcResult = {
  data: { timeframe: 90, stats: { roi: 12 }, extras: { merged_portfolio_count: null }, series: {} },
  error: null,
}

beforeEach(() => jest.clearAllMocks())

describe('profileStyleLabelsFromStatsExtras', () => {
  it('reads the key each parser writes: Bitget style_labels, HTX style_tags', () => {
    expect(profileStyleLabelsFromStatsExtras('bitget_futures', { style_labels: ['高频'] })).toEqual(
      ['高频']
    )
    expect(profileStyleLabelsFromStatsExtras('bitget_cfd', { style_labels: ['超短线'] })).toEqual([
      '超短线',
    ])
    expect(
      profileStyleLabelsFromStatsExtras('htx_futures', {
        style_tags: ['Short-term', 'Momentum', 'Prudent'],
      })
    ).toEqual(['Short-term', 'Momentum', 'Prudent'])
    // The other source's key is not read.
    expect(profileStyleLabelsFromStatsExtras('htx_spot', { style_labels: ['Prudent'] })).toEqual([])
  })

  it('keeps trimmed, non-empty, distinct strings only', () => {
    expect(
      profileStyleLabelsFromStatsExtras('htx_spot', {
        style_tags: [' Short-term ', '', 'Short-term', 7, null, 'Prudent'],
      })
    ).toEqual(['Short-term', 'Prudent'])
  })

  it.each([
    ['no extras', null],
    ['an array', ['高频']],
    ['a string value', { style_labels: '高频' }],
    ['no labels', { stats_scope: 'all_time' }],
  ])('is empty for %s', (_case, extras) => {
    expect(profileStyleLabelsFromStatsExtras('bitget_futures', extras)).toEqual([])
  })

  it('is empty for a source without profile labels', () => {
    expect(profileStyleLabelsFromStatsExtras('mexc_futures', { style_labels: ['x'] })).toEqual([])
    expect(sourceHasProfileStyleLabels('bitget_spot')).toBe(false)
    expect(sourceHasProfileStyleLabels('gate_futures')).toBe(false)
  })
})

describe('fetchProfileStyleLabels', () => {
  it('reads the 90D row of a fresh profile and returns its labels', async () => {
    const { client, rpc } = fakeSupabase(() =>
      freshCore({ style_labels: ['高频', '多元专家'], copier_count_current: 91 })
    )

    await expect(fetchProfileStyleLabels(client, 'bitget_futures', 'uid-1')).resolves.toEqual([
      '高频',
      '多元专家',
    ])
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('arena_core_modules', {
      p_source: 'bitget_futures',
      p_trader: 'uid-1',
      p_timeframe: 90,
    })
  })

  it('is empty for a stale row (allowlisted extras) and for no row', async () => {
    const stale = fakeSupabase(() => staleCore)
    await expect(fetchProfileStyleLabels(stale.client, 'htx_futures', 'u')).resolves.toEqual([])
    const none = fakeSupabase(() => ({ data: null, error: null }))
    await expect(fetchProfileStyleLabels(none.client, 'htx_futures', 'u')).resolves.toEqual([])
    expect(logger.error).not.toHaveBeenCalled()
  })

  it('logs an RPC error and returns nothing', async () => {
    const { client } = fakeSupabase(() => ({
      data: null,
      error: { message: 'function does not exist', code: 'PGRST202' },
    }))

    await expect(fetchProfileStyleLabels(client, 'htx_spot', 'u')).resolves.toEqual([])
    expect(logger.error).toHaveBeenCalledWith(
      '[serving] RPC arena_core_modules failed',
      expect.objectContaining({ code: 'PGRST202' })
    )
  })

  it('does not query other sources', async () => {
    const { client, rpc } = fakeSupabase(() => freshCore({ style_labels: ['x'] }))
    for (const source of ['bitget_spot', 'mexc_futures', 'binance_futures']) {
      await expect(fetchProfileStyleLabels(client, source, 'u')).resolves.toEqual([])
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('gives up past the deadline, aborts the read and logs it', async () => {
    const { client, signals } = fakeSupabase(() => new Promise<RpcResult>(() => {}))

    const started = Date.now()
    await expect(fetchProfileStyleLabels(client, 'bitget_cfd', 'u', 40)).resolves.toEqual([])
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(signals).toHaveLength(1)
    expect(signals[0].aborted).toBe(true)
    expect(logger.warn).toHaveBeenCalled()
  })
})

describe('getPublicFirstScreen profile style labels', () => {
  const firstScreenRpc = (source: string): RpcResult => ({
    data: {
      source,
      exchangeTraderId: 'uid-1',
      nickname: 'Alice',
      entries: [{ timeframe: 90, headlineWinRate: null, extras: {}, asOf: '2026-12-18T00:00:00Z' }],
    },
    error: null,
  })

  beforeEach(() => {
    cohortMock.mockReset()
    cohortMock.mockResolvedValue({
      rows: [{ season_id: '90D', rank: 1, roi: 12.5, win_rate: 60, max_drawdown: 10 }],
      rankingVisibility: 'verified',
      rankingVisibilityReason: null,
    } as unknown as Awaited<ReturnType<typeof fetchPublicProfileRankingRows>>)
  })

  it('attaches the labels of a fresh HTX profile, and nothing else from the stats row', async () => {
    const { client } = fakeSupabase((fn) =>
      fn === 'arena_first_screen'
        ? firstScreenRpc('htx_futures')
        : freshCore({ style_tags: ['Short-term', 'Prudent'], introduction: 'hi' })
    )

    const firstScreen = await getPublicFirstScreen(client, 'htx_futures', 'uid-1')

    expect(firstScreen?.profileStyleLabels).toEqual(['Short-term', 'Prudent'])
    expect(firstScreen?.entries[0].extras).toEqual({ win_rate: 60, mdd: 10 })
  })

  it('omits the field for a stale row and when the read throws', async () => {
    const stale = fakeSupabase((fn) =>
      fn === 'arena_first_screen' ? firstScreenRpc('bitget_futures') : staleCore
    )
    const fromStale = await getPublicFirstScreen(stale.client, 'bitget_futures', 'uid-1')
    expect(fromStale).not.toHaveProperty('profileStyleLabels')

    const broken = fakeSupabase((fn) => {
      if (fn === 'arena_first_screen') return firstScreenRpc('bitget_futures')
      throw new Error('network down')
    })
    const fromBroken = await getPublicFirstScreen(broken.client, 'bitget_futures', 'uid-1')
    expect(fromBroken?.entries[0].rank).toBe(1)
    expect(fromBroken).not.toHaveProperty('profileStyleLabels')
    expect(logger.warn).toHaveBeenCalledWith(
      '[serving] profile style labels read for bitget_futures failed:',
      'network down'
    )
  })

  it('reads no stats row for a board-label source', async () => {
    const { client, rpc } = fakeSupabase((fn) =>
      fn === 'arena_first_screen' ? firstScreenRpc('gate_futures') : freshCore({})
    )

    const firstScreen = await getPublicFirstScreen(client, 'gate_futures', 'uid-1')

    expect(firstScreen).not.toHaveProperty('profileStyleLabels')
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(['arena_first_screen'])
  })
})
