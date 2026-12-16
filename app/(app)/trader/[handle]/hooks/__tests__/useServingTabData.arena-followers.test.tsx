import { renderHook } from '@testing-library/react'
import { useServingTabData } from '../useServingTabData'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'
import type { SourceCapability, TraderFirstScreen } from '@/lib/data/serving/types'

jest.mock('@/lib/hooks/useTraderRecords', () => ({ useTraderRecords: jest.fn() }))

const capability: SourceCapability = {
  timeframes: { '7': 'native', '30': 'native', '90': 'native' },
  inceptionTf: false,
  metrics: [],
  surfaces: {
    positions: false,
    position_history: false,
    orders: false,
    transfers: false,
    copiers: false,
  },
  copierDepth: 'none',
  currency: 'USD',
  isOnchain: false,
  derivedBoardNote: false,
  exchangeName: 'Test Exchange',
}

type Entry = TraderFirstScreen['entries'][number]
const entry = (timeframe: 7 | 30 | 90, arenaFollowers?: number | null): Entry => ({
  timeframe,
  rank: null,
  rankingVisibility: 'unknown',
  rankingVisibilityReason: 'raw',
  headlineRoi: null,
  headlinePnl: null,
  headlineWinRate: null,
  ...(arenaFollowers !== undefined ? { arenaFollowers } : {}),
  extras: {},
  provenance: { source: 'bybit', asOf: '2026-12-16T00:00:00.000Z' },
})

function followers(entries: Entry[]) {
  ;(useTraderRecords as jest.Mock).mockImplementation(() => ({
    rows: [],
    provenance: null,
    completeness: null,
    isPendingUpstream: false,
    isLoading: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(),
    error: null,
    refetch: jest.fn(),
  }))
  const view = renderHook(() =>
    useServingTabData(
      { source: 'bybit', exchangeTraderId: 't', nickname: 'T', avatarSrc: null, entries },
      capability,
      true
    )
  )
  return view.result.current.traderProfile?.followers
}

// T5: the Arena follower count is account-level but only carried on a period
// whose ranking is verified.
describe('useServingTabData Arena follower count', () => {
  it('uses the count from whichever period carries it, not only 90D', () => {
    expect(followers([entry(7), entry(30, 5), entry(90, null)])).toBe(5)
  })

  it('leaves it unset when no period carries a count', () => {
    expect(followers([entry(7), entry(30, null), entry(90, null)])).toBeUndefined()
  })
})
