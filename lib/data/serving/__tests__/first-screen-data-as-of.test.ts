import { overlayPublicFirstScreenRanking } from '@/lib/data/serving/first-screen'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import type { PublicProfileRankingResult } from '@/lib/data/trader/public-profile-ranking'

/**
 * #1199: the trader page dates its published figures with the first-screen
 * entry's provenance.asOf. The published row's own data time replaces the
 * board observation's time when it is known; otherwise nothing changes.
 */
const BOARD_AS_OF = '2026-12-15T06:00:00.000Z'

const entry = (timeframe: 30 | 90): TraderFirstScreen['entries'][number] => ({
  timeframe,
  rank: null,
  rankingVisibility: 'unknown',
  rankingVisibilityReason: 'raw',
  headlineRoi: null,
  headlinePnl: null,
  headlineWinRate: null,
  extras: {},
  provenance: { source: 'mexc', asOf: BOARD_AS_OF },
})

const screen: TraderFirstScreen = {
  source: 'mexc',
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

function cohort(rows: Array<Record<string, unknown>>): PublicProfileRankingResult {
  return {
    rows: rows.map((row) => ({
      source: 'mexc',
      source_trader_id: 'trader-1',
      season_id: '90D',
      rank: 3,
      roi: 10,
      ...row,
    })) as PublicProfileRankingResult['rows'],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  }
}

describe('first-screen overlay: row data time (#1199)', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T12:00:00.000Z'))
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it("dates a derived timeframe with the row's own data_as_of (#1373)", () => {
    const [d30, d90] = overlayPublicFirstScreenRanking(
      screen,
      cohort([{ data_as_of: '2026-12-14T02:30:00+00:00' }]),
      new Set([90])
    ).entries
    expect(d90.provenance).toEqual({ source: 'mexc', asOf: '2026-12-14T02:30:00.000Z' })
    // No published 30D row: its observation time is untouched.
    expect(d30.provenance.asOf).toBe(BOARD_AS_OF)
  })

  it('keeps the board time for a native timeframe even when data_as_of is older (#1373)', () => {
    // On a native board data_as_of can be a profile-captured risk metric's
    // time; ROI and PnL were captured with the board.
    for (const derived of [new Set<7 | 30 | 90>(), new Set<7 | 30 | 90>([30]), undefined]) {
      const d90 = overlayPublicFirstScreenRanking(
        screen,
        cohort([{ data_as_of: '2026-12-14T02:30:00+00:00' }]),
        derived
      ).entries[1]
      expect(d90.rankingVisibility).toBe('verified')
      // The row time stays the board's; the oldest value rides along (#1460).
      expect(d90.provenance).toEqual({
        source: 'mexc',
        asOf: BOARD_AS_OF,
        oldestValueAsOf: '2026-12-14T02:30:00.000Z',
      })
    }
  })

  it('keeps the board time when data_as_of is NULL, absent or unusable', () => {
    for (const row of [
      { data_as_of: null },
      {},
      { data_as_of: 'not-a-time' },
      { data_as_of: '1970-01-01T00:00:00Z' },
    ]) {
      const d90 = overlayPublicFirstScreenRanking(screen, cohort([row]), new Set([90])).entries[1]
      expect(d90.rankingVisibility).toBe('verified')
      expect(d90.provenance).toEqual({ source: 'mexc', asOf: BOARD_AS_OF })
    }
  })

  it('does not apply data_as_of to a row that fails the published proof', () => {
    const d90 = overlayPublicFirstScreenRanking(
      screen,
      cohort([{ roi: null, data_as_of: '2026-12-14T02:30:00.000Z' }]),
      new Set([90])
    ).entries[1]
    expect(d90.rankingVisibility).toBe('unknown')
    expect(d90.provenance.asOf).toBe(BOARD_AS_OF)
  })
})
