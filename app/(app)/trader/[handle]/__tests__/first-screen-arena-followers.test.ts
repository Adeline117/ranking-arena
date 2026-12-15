import { overlayPublicFirstScreenRanking } from '@/lib/data/serving/first-screen'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import type { PublicProfileRankingResult } from '@/lib/data/trader/public-profile-ranking'

const entry = (timeframe: 30 | 90): TraderFirstScreen['entries'][number] => ({
  timeframe,
  rank: null,
  rankingVisibility: 'unknown',
  rankingVisibilityReason: 'raw',
  headlineRoi: null,
  headlinePnl: null,
  headlineWinRate: null,
  extras: {},
  provenance: { source: 'bybit', asOf: '2026-12-15T00:00:00.000Z' },
})

const screen: TraderFirstScreen = {
  source: 'bybit',
  exchangeTraderId: 'trader-1',
  nickname: 'Trader',
  avatarMirrorUrl: null,
  avatarOriginUrl: null,
  avatarSrc: null,
  walletAddress: null,
  traderKind: 'human',
  botStrategy: null,
  entries: [entry(30), entry(90)],
}

function cohort(followers: unknown): PublicProfileRankingResult {
  return {
    rows: [
      {
        source: 'bybit',
        source_trader_id: 'trader-1',
        season_id: '90D',
        rank: 3,
        roi: 10,
        followers,
      },
    ],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  }
}

describe('first-screen Arena follower count (T5)', () => {
  it('takes the follower count from the published row of a verified timeframe', () => {
    const [d30, d90] = overlayPublicFirstScreenRanking(screen, cohort(42)).entries
    expect(d90.rankingVisibility).toBe('verified')
    expect(d90.arenaFollowers).toBe(42)
    // No published 30D row: no follower count is attached to it.
    expect(d30.rankingVisibility).not.toBe('verified')
    expect(d30.arenaFollowers).toBeUndefined()
  })

  it('drops a malformed follower count instead of passing it through', () => {
    expect(overlayPublicFirstScreenRanking(screen, cohort(-3)).entries[1].arenaFollowers).toBeNull()
    expect(
      overlayPublicFirstScreenRanking(screen, cohort(null)).entries[1].arenaFollowers
    ).toBeNull()
  })
})
