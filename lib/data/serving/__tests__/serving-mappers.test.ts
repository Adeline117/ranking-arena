/**
 * Serving-layer mapper tests (spec §2.4/§6) — RPC jsonb → frontend contracts.
 */

const mockFetchPublicProfileRankingRows = jest.fn()
jest.mock('@/lib/data/trader/public-profile-ranking', () => ({
  PUBLIC_PROFILE_RANKING_PERIODS: ['7D', '30D', '90D'],
  fetchPublicProfileRankingRows: (...args: unknown[]) => mockFetchPublicProfileRankingRows(...args),
}))

import type { SupabaseClient } from '@supabase/supabase-js'
import { projectBoardExtras } from '../board-extras'
import { getFirstScreen, getPublicFirstScreen, synthesizeFirstScreen } from '../first-screen'
import { isFresh, tfToInt } from '../core'
import { getSourceCapabilities } from '../capabilities'

function rpcClient(data: unknown, error: unknown = null): SupabaseClient {
  return { rpc: jest.fn().mockResolvedValue({ data, error }) } as unknown as SupabaseClient
}

describe('projectBoardExtras', () => {
  it('projects the bitget UTA board row into superset keys', () => {
    const raw = {
      traderUid: 'beb24d718eb23b54ac91',
      followCount: 72,
      itemVoList: [
        { showColumnCode: 'profit_rate', comparedValue: '305513.07' },
        { showColumnCode: 'total_income', comparedValue: '7350.77' },
        { showColumnCode: 'total_follow_profit', comparedValue: '1209.79' },
        { showColumnCode: 'max_retracement', comparedValue: '4.83' },
        { showColumnCode: 'winning_rate', comparedValue: '58.33' },
      ],
      // The real board shape; entries no longer store it and it was never an array.
      klineProfit: { rows: [{ amount: '-14.76', dataTime: 1787760000000 }] },
    }
    expect(projectBoardExtras('bitget_futures', raw)).toEqual({
      win_rate: 58.33,
      mdd: 4.83,
      copier_count: 72,
    })
  })

  it('drops NULL fields entirely (NULL-collapse, no dashes)', () => {
    const extras = projectBoardExtras('bitget_futures', { traderUid: 'x', followCount: 5 })
    expect(extras).toEqual({ copier_count: 5 })
    expect('mdd' in extras).toBe(false)
  })

  it('falls back to generic key scan for unknown sources', () => {
    expect(
      projectBoardExtras('some_future_exchange', { winRate: 61.2, maxDrawdown: 9.1, copiers: 14 })
    ).toEqual({ win_rate: 61.2, mdd: 9.1, copier_count: 14 })
  })

  it('carries HTX’s own drawdown above 100% apart (#1611)', () => {
    expect(projectBoardExtras('htx_futures', { mdd: '1.570000', winRate: '0.5' })).toEqual({
      win_rate: 0.5,
      mdd: 1.57,
      exchange_mdd_roi_points: 157,
    })
    expect(projectBoardExtras('htx_spot', { mdd: '1.2532' })).toMatchObject({
      exchange_mdd_roi_points: 125.32,
    })
    expect(projectBoardExtras('htx_futures', { mdd: '0.3' })).toEqual({ mdd: 0.3 })
    expect(projectBoardExtras('htx_futures', { mdd: null })).toEqual({})
    // Other sources never get the key, whatever their raw mdd.
    expect(projectBoardExtras('gate_futures', { mdd: '1.57' })).toEqual({ mdd: 1.57 })
    // HTX ignores the timeframe argument.
    expect(projectBoardExtras('htx_futures', { mdd: '1.57' }, 30)).toMatchObject({
      exchange_mdd_roi_points: 157,
    })
    expect(projectBoardExtras('htx_futures', { mdd: '1.57' })).not.toHaveProperty(
      'exchange_mdd_capped'
    )
  })

  it('carries Phemex’s own 100% drawdown for the entry’s window (#1658)', () => {
    const row = { userId: 4596371, mdd30d: '1', mdd90d: '0.4' }
    expect(projectBoardExtras('phemex_futures', row, 30)).toEqual({ exchange_mdd_capped: 100 })
    expect(projectBoardExtras('phemex_futures', row, 90)).toEqual({})
    const other = { userId: 1495391, mdd30d: '0.2', mdd90d: '1.0000' }
    expect(projectBoardExtras('phemex_futures', other, 30)).toEqual({})
    expect(projectBoardExtras('phemex_futures', other, 90)).toEqual({ exchange_mdd_capped: 100 })
    // Never more than the 100% the exchange shows.
    expect(projectBoardExtras('phemex_futures', { mdd30d: '3.2' }, 30)).toEqual({
      exchange_mdd_capped: 100,
    })
    // No window (or one Phemex does not board) → nothing.
    expect(projectBoardExtras('phemex_futures', row)).toEqual({})
    expect(projectBoardExtras('phemex_futures', row, 7)).toEqual({})
    expect(projectBoardExtras('phemex_futures', { mdd30d: '0.9999' }, 30)).toEqual({})
    expect(projectBoardExtras('phemex_futures', { mdd30d: null }, 30)).toEqual({})
  })

  it('carries MEXC’s own 100% drawdown on the native 7D and derived 30D/90D rows (#1671)', () => {
    // Native 7D board row: maxDrawdown7 as a fraction.
    expect(projectBoardExtras('mexc_futures', { uid: 95360196, maxDrawdown7: 1 }, 7)).toEqual({
      exchange_mdd_capped: 100,
    })
    expect(projectBoardExtras('mexc_futures', { maxDrawdown7: '4.313' }, 7)).toEqual({
      exchange_mdd_capped: 100,
    })
    expect(projectBoardExtras('mexc_futures', { maxDrawdown7: 0.9999 }, 7)).toEqual({})
    expect(projectBoardExtras('mexc_futures', { maxDrawdown7: null }, 7)).toEqual({})
    // derive-boards rows: the profile's drawdown in percent.
    const derived = { derived: true, derived_sort: 'roi', stats_as_of: '2026-12-19T00:00:00Z' }
    for (const timeframe of [30, 90]) {
      expect(
        projectBoardExtras('mexc_futures', { ...derived, exchange_mdd_pct: 100 }, timeframe)
      ).toEqual({ exchange_mdd_capped: 100 })
      expect(projectBoardExtras('mexc_futures', derived, timeframe)).toEqual({})
      expect(
        projectBoardExtras('mexc_futures', { ...derived, exchange_mdd_pct: 99.99 }, timeframe)
      ).toEqual({})
    }
    // Never above the 100 the exchange shows.
    expect(projectBoardExtras('mexc_futures', { exchange_mdd_pct: '431.3' }, 90)).toEqual({
      exchange_mdd_capped: 100,
    })
    // Each window reads only its own field.
    expect(projectBoardExtras('mexc_futures', { maxDrawdown7: 1 }, 30)).toEqual({})
    expect(projectBoardExtras('mexc_futures', { exchange_mdd_pct: 100 }, 7)).toEqual({})
    expect(projectBoardExtras('mexc_futures', { maxDrawdown7: 1 })).toEqual({})
    // The style labels are unchanged alongside it.
    expect(
      projectBoardExtras(
        'mexc_futures',
        { maxDrawdown7: 1, tags: [{ code: 1, content: '稳健' }] },
        7
      )
    ).toEqual({ exchange_mdd_capped: 100, exchange_style_labels: ['稳健'] })
  })

  it('leaves HTX and Phemex as they were (#1671)', () => {
    expect(projectBoardExtras('htx_futures', { mdd: '1.57', exchange_mdd_pct: 100 }, 30)).toEqual({
      mdd: 1.57,
      exchange_mdd_roi_points: 157,
    })
    expect(projectBoardExtras('phemex_futures', { mdd30d: '1', maxDrawdown7: 1 }, 7)).toEqual({})
    expect(
      projectBoardExtras('phemex_futures', { mdd30d: '0.2', exchange_mdd_pct: 100 }, 30)
    ).toEqual({})
    expect(projectBoardExtras('gate_futures', { exchange_mdd_pct: 100 }, 30)).toEqual({})
  })

  it('returns {} for junk input', () => {
    expect(projectBoardExtras('bitget_futures', null)).toEqual({})
    expect(projectBoardExtras('bitget_futures', undefined)).toEqual({})
  })
})

describe('getPublicFirstScreen', () => {
  const rpcPayload = {
    source: 'bitget_futures',
    exchangeTraderId: 'beb24d718eb23b54ac91',
    nickname: 'AI-HUB',
    avatarMirrorUrl: null,
    avatarOriginUrl: 'https://qrc.bgstatic.com/otc/images/a.png',
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    currency: 'USDT',
    entries: [
      {
        timeframe: 30,
        rank: 1,
        headlineRoi: 305513.07,
        headlinePnl: '7350.77',
        headlineWinRate: 58.33,
        currency: 'USDT',
        extras: { followCount: 72, itemVoList: [] },
        asOf: '2026-06-10T12:00:00Z',
      },
      // timeframe 0 (inception) must never surface on the first screen
      {
        timeframe: 0,
        rank: 9,
        headlineRoi: 1,
        headlinePnl: null,
        headlineWinRate: null,
        currency: null,
        extras: {},
        asOf: '2026-06-10T12:00:00Z',
      },
    ],
  }

  beforeEach(() => {
    mockFetchPublicProfileRankingRows.mockResolvedValue({
      rows: [],
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'public_cohort_unavailable',
    })
  })

  it('keeps raw RPC rank/ROI/PnL unknown when the sealed cohort is unavailable', async () => {
    const fs = await getPublicFirstScreen(
      rpcClient(rpcPayload),
      'bitget_futures',
      'beb24d718eb23b54ac91'
    )
    expect(fs).not.toBeNull()
    expect(fs!.nickname).toBe('AI-HUB')
    // No mirror and a proxy-required origin → client renders its local fallback.
    expect(fs!.avatarSrc).toBeNull()
    expect(fs!.entries).toHaveLength(1)
    expect(fs!.entries[0]).toMatchObject({
      rank: null,
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'public_cohort_unavailable',
      headlineRoi: null,
      headlinePnl: null,
    })
    expect(JSON.stringify(fs!.entries[0])).not.toContain('305513.07')
    expect(JSON.stringify(fs!.entries[0])).not.toContain('7350.77')
    expect(fs!.entries[0].extras.copier_count).toBe(72)
    expect(fs!.entries[0].provenance).toEqual({
      source: 'bitget_futures',
      asOf: '2026-06-10T12:00:00Z',
    })
  })

  it('uses only sealed rank and ROI, while keeping PnL null without a public currency proof', async () => {
    mockFetchPublicProfileRankingRows.mockResolvedValueOnce({
      rows: [
        {
          season_id: '30D',
          source: 'bitget_futures',
          source_trader_id: 'beb24d718eb23b54ac91',
          rank: 5,
          roi: 12.34,
          pnl: 999999,
        },
      ],
      rankingVisibility: 'partial',
      rankingVisibilityReason: 'public_period_not_published',
    })

    const fs = await getFirstScreen(rpcClient(rpcPayload), 'bitget_futures', 'beb24d718eb23b54ac91')

    expect(fs?.entries[0]).toMatchObject({
      rank: 5,
      rankingVisibility: 'verified',
      rankingVisibilityReason: null,
      headlineRoi: 12.34,
      headlinePnl: null,
    })
    expect(mockFetchPublicProfileRankingRows).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: 'bitget_futures',
        sourceTraderId: 'beb24d718eb23b54ac91',
        periods: ['7D', '30D', '90D'],
      })
    )
  })

  it('fails closed when the arena RPC identity disagrees with the sealed cohort scope', async () => {
    mockFetchPublicProfileRankingRows.mockResolvedValueOnce({
      rows: [
        {
          season_id: '30D',
          source: 'bitget_futures',
          source_trader_id: 'beb24d718eb23b54ac91',
          rank: 5,
          roi: 12.34,
        },
      ],
      rankingVisibility: 'partial',
      rankingVisibilityReason: 'public_period_not_published',
    })

    const fs = await getPublicFirstScreen(
      rpcClient({ ...rpcPayload, exchangeTraderId: 'different-account' }),
      'bitget_futures',
      'beb24d718eb23b54ac91'
    )

    expect(fs?.entries[0]).toMatchObject({
      rank: null,
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'first_screen_identity_mismatch',
      headlineRoi: null,
      headlinePnl: null,
    })
  })

  it('reads the public cohort under the public alias while the RPC keeps the slug', async () => {
    mockFetchPublicProfileRankingRows.mockResolvedValue({
      rows: [
        {
          source: 'bitget',
          source_trader_id: 'beb24d718eb23b54ac91',
          season_id: '30D',
          rank: 4,
          roi: 12.34,
        },
      ],
      rankingVisibility: 'partial',
      rankingVisibilityReason: 'public_period_not_published',
    })

    const fs = await getPublicFirstScreen(
      rpcClient(rpcPayload),
      'bitget_futures',
      'beb24d718eb23b54ac91',
      'bitget'
    )

    expect(mockFetchPublicProfileRankingRows).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ source: 'bitget', sourceTraderId: 'beb24d718eb23b54ac91' })
    )
    expect(fs?.source).toBe('bitget_futures')
    expect(fs?.entries[0]).toMatchObject({ rank: 4, headlineRoi: 12.34 })
  })

  it('returns null for an unknown trader but throws when the read fails', async () => {
    expect(await getFirstScreen(rpcClient(null), 'bitget_futures', 'nope')).toBeNull()
    await expect(getFirstScreen(rpcClient(null, { message: 'x' }), 's', 't')).rejects.toThrow(
      'arena_first_screen failed'
    )
  })
})

describe('serving core helpers', () => {
  it('tfToInt maps inception to 0', () => {
    expect(tfToInt('inception')).toBe(0)
    expect(tfToInt(7)).toBe(7)
  })

  it('isFresh respects the TTL window', () => {
    expect(isFresh(new Date(Date.now() - 30_000).toISOString(), 60)).toBe(true)
    expect(isFresh(new Date(Date.now() - 90_000).toISOString(), 60)).toBe(false)
    expect(isFresh(null, 60)).toBe(false)
    expect(isFresh('garbage', 60)).toBe(false)
  })
})

describe('getSourceCapabilities', () => {
  it('maps native/derived/absent timeframes, inception flag and surfaces', async () => {
    const supabase = rpcClient({
      bitget_bots: {
        exchangeName: 'Bitget',
        currency: 'USDT',
        isOnchain: false,
        copierDepth: 'full',
        timeframesNative: [0, 7, 30, 90],
        timeframesDerived: [],
        metrics: ['roi', 'pnl', 'mdd'],
        surfaces: { positions: true, copiers: true },
      },
      mexc_futures: {
        exchangeName: 'MEXC',
        currency: 'USDT',
        isOnchain: false,
        copierDepth: 'bogus-depth',
        timeframesNative: [7],
        timeframesDerived: [30, 90],
        metrics: [],
        surfaces: {},
        publicSource: 'mexc',
      },
    })
    const caps = await getSourceCapabilities(supabase)
    expect(caps.bitget_bots.inceptionTf).toBe(true)
    expect(caps.bitget_bots.timeframes).toEqual({ '7': 'native', '30': 'native', '90': 'native' })
    expect(caps.bitget_bots.surfaces.positions).toBe(true)
    expect(caps.bitget_bots.surfaces.orders).toBe(false)
    expect(caps.mexc_futures.timeframes).toEqual({
      '7': 'native',
      '30': 'derived',
      '90': 'derived',
    })
    expect(caps.mexc_futures.derivedBoardNote).toBe(true)
    expect(caps.mexc_futures.copierDepth).toBe('none') // unknown depth collapses safely
    // #1291: the public name rows carry; absent before the migration, never guessed.
    expect(caps.mexc_futures.publicSource).toBe('mexc')
    expect(caps.bitget_bots.publicSource).toBeNull()
  })

  it('throws on an RPC error or an empty matrix, so no cache stores a failure as {}', async () => {
    await expect(getSourceCapabilities(rpcClient(null, { message: 'x' }))).rejects.toThrow(
      'arena_source_capabilities unavailable: x'
    )
    await expect(getSourceCapabilities(rpcClient({}))).rejects.toThrow(
      'arena_source_capabilities unavailable: empty capability matrix'
    )
  })
})

describe('synthesizeFirstScreen', () => {
  const resolved = {
    source: 'bybit',
    exchangeTraderId: 'uid-1',
    nickname: 'Alice',
    avatarMirrorUrl: null,
    avatarOriginUrl: null,
  }

  it('builds an empty serving board from the resolved identity', () => {
    const fs = synthesizeFirstScreen(resolved, { readFailed: false })
    expect(fs).toMatchObject({ source: 'bybit', exchangeTraderId: 'uid-1', entries: [] })
    expect(fs.readFailed).toBeUndefined()
  })

  it('marks a failed read so the page can say so', () => {
    expect(synthesizeFirstScreen(resolved, { readFailed: true }).readFailed).toBe(true)
  })
})
