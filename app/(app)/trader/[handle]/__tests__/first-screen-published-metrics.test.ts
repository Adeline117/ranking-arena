/**
 * First-screen win rate / max drawdown are the published ranking values.
 *
 * The raw board rows below are the first row of the repo's real adapter
 * fixtures. All three exchanges send these metrics as FRACTIONS; a page that
 * printed them through its percent formatter showed e.g. "-0.3%" for a 29.7%
 * drawdown. After the public overlay they must equal what the ranking
 * publishes, and the summary must print that.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { projectBoardExtras } from '@/lib/data/serving/board-extras'
import { overlayPublicFirstScreenRanking } from '@/lib/data/serving/first-screen'
import type { TraderFirstScreen } from '@/lib/data/serving/types'
import type { PublicProfileRankingResult } from '@/lib/data/trader/public-profile-ranking'
import { buildTraderSummaryRows } from '../TraderServerSummary'

function firstBoardRow(fixture: string): Record<string, unknown> {
  const find = (value: unknown): Record<string, unknown> | null => {
    if (Array.isArray(value)) {
      return value.length > 0 && typeof value[0] === 'object' && value[0] !== null
        ? (value[0] as Record<string, unknown>)
        : null
    }
    if (typeof value === 'object' && value !== null) {
      for (const child of Object.values(value)) {
        const found = find(child)
        if (found) return found
      }
    }
    return null
  }
  const row = find(
    JSON.parse(readFileSync(join(process.cwd(), 'lib/ingest/adapters', fixture), 'utf8'))
  )
  if (!row) throw new Error(`no board row in ${fixture}`)
  return row
}

function firstScreen(source: string, raw: Record<string, unknown>): TraderFirstScreen {
  return {
    source,
    exchangeTraderId: 'trader-1',
    nickname: 'Trader',
    avatarMirrorUrl: null,
    avatarOriginUrl: null,
    avatarSrc: null,
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    entries: [
      {
        timeframe: 30,
        rank: 1,
        rankingVisibility: 'unknown',
        rankingVisibilityReason: null,
        headlineRoi: 1,
        headlinePnl: null,
        // What a consumer falls back to when the board parser left it empty.
        headlineWinRate: null,
        extras: projectBoardExtras(source, raw, 30),
        provenance: { source, asOf: '2026-11-25T00:00:00.000Z' },
      },
    ],
  } as TraderFirstScreen
}

function published(
  source: string,
  metrics: { win_rate: number | null; max_drawdown: number | null }
): PublicProfileRankingResult {
  return {
    rows: [
      { source, source_trader_id: 'trader-1', season_id: '30D', rank: 7, roi: 12.5, ...metrics },
    ],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  }
}

const t = (key: string) => key

describe.each([
  [
    'htx_futures',
    'htx/__tests__/fixtures/rank-futures-p1.json',
    { win_rate: 100, max_drawdown: 12.53 },
  ],
  [
    'gate_futures',
    'gate/__tests__/fixtures/leaderboard-fut-p1.json',
    { win_rate: 50, max_drawdown: 29.7 },
  ],
  [
    'blofin_futures',
    'blofin/__tests__/fixtures/board-fut-7.json',
    { win_rate: 61, max_drawdown: 71.15 },
  ],
])('%s board row (%s)', (source, fixture, metrics) => {
  const raw = firstBoardRow(fixture)
  const rawExtras = projectBoardExtras(source, raw)

  it('really is a fractional raw value — the thing that must not be rendered', () => {
    expect(typeof rawExtras.mdd).toBe('number')
    expect(rawExtras.mdd as number).toBeLessThan(2)
  })

  it('shows the published win rate and drawdown, not the raw fractions', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen(source, raw),
      published(source, metrics)
    ).entries[0]

    expect(entry.extras.mdd).toBe(metrics.max_drawdown)
    expect(entry.extras.win_rate).toBe(metrics.win_rate)
    expect(entry.headlineWinRate).toBe(metrics.win_rate)

    // What the server summary prints from those values.
    const rows = buildTraderSummaryRows(
      { winRate: entry.headlineWinRate, maxDrawdown: entry.extras.mdd as number },
      t
    )
    expect(rows.find((row) => row.key === 'mdd')?.value).toBe(
      `-${metrics.max_drawdown.toFixed(1)}%`
    )
    expect(rows.find((row) => row.key === 'win')?.value).toBe(`${metrics.win_rate.toFixed(1)}%`)
  })

  it('shows neither when the ranking publishes neither, instead of falling back to raw', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen(source, raw),
      published(source, { win_rate: null, max_drawdown: null })
    ).entries[0]

    expect('mdd' in entry.extras).toBe(false)
    expect('win_rate' in entry.extras).toBe(false)
    expect(entry.headlineWinRate).toBeNull()
    expect(
      buildTraderSummaryRows({ winRate: entry.headlineWinRate, maxDrawdown: undefined }, t).map(
        (row) => row.key
      )
    ).toEqual([])
  })

  it('shows neither when the trader is not on the board at all', () => {
    const entry = overlayPublicFirstScreenRanking(firstScreen(source, raw), {
      rows: [],
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'public_rank_unavailable',
    }).entries[0]

    expect('mdd' in entry.extras).toBe(false)
    expect('win_rate' in entry.extras).toBe(false)
    expect(entry.headlineWinRate).toBeNull()
    expect(entry.rank).toBeNull()
  })
})

describe('HTX drawdown above 100% (#1611)', () => {
  const raw = firstBoardRow('htx/__tests__/fixtures/rank-futures-p1.json')

  it('the fixture row really is above 100% (mdd "1.253200")', () => {
    expect(projectBoardExtras('htx_futures', raw).exchange_mdd_roi_points).toBe(125.32)
  })

  it('keeps the exchange value when the ranking publishes no drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('htx_futures', raw),
      published('htx_futures', { win_rate: 100, max_drawdown: null })
    ).entries[0]
    expect('mdd' in entry.extras).toBe(false)
    expect(entry.extras.exchange_mdd_roi_points).toBe(125.32)
  })

  it('drops it when the ranking publishes a drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('htx_futures', raw),
      published('htx_futures', { win_rate: 100, max_drawdown: 40 })
    ).entries[0]
    expect(entry.extras.mdd).toBe(40)
    expect('exchange_mdd_roi_points' in entry.extras).toBe(false)
  })
})

describe('Phemex drawdown at its 100% cap (#1658)', () => {
  const fixtureRow = firstBoardRow('phemex/__tests__/fixtures/recommend-p1.json')
  // The fixture's real row, with the 30D drawdown the exchange page shows as 100.00%.
  const raw = { ...fixtureRow, mdd30d: '1', mdd90d: '0.189' }

  it('the fixture row carries both windows as fractions', () => {
    expect(fixtureRow).toMatchObject({ mdd30d: '0.08', mdd90d: '0.189' })
    expect(projectBoardExtras('phemex_futures', fixtureRow, 30)).not.toHaveProperty(
      'exchange_mdd_capped'
    )
  })

  it('keeps the exchange value when the ranking publishes no drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('phemex_futures', raw),
      published('phemex_futures', { win_rate: 50, max_drawdown: null })
    ).entries[0]
    expect('mdd' in entry.extras).toBe(false)
    expect(entry.extras.exchange_mdd_capped).toBe(100)
    expect('exchange_mdd_roi_points' in entry.extras).toBe(false)
  })

  it('drops it when the ranking publishes a drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('phemex_futures', raw),
      published('phemex_futures', { win_rate: 50, max_drawdown: 40 })
    ).entries[0]
    expect(entry.extras.mdd).toBe(40)
    expect('exchange_mdd_capped' in entry.extras).toBe(false)
  })
})

describe('MEXC derived 30D drawdown at its 100% cap (#1671)', () => {
  // A row derive-boards synthesizes for 30D, with the profile's 100% drawdown.
  const raw = {
    derived: true,
    derived_sort: 'roi',
    stats_as_of: '2026-12-19T00:00:00.000Z',
    profile_attempt_seq: 42,
    exchange_mdd_pct: 100,
  }

  it('keeps the exchange value when the ranking publishes no drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('mexc_futures', raw),
      published('mexc_futures', { win_rate: 50, max_drawdown: null })
    ).entries[0]
    expect('mdd' in entry.extras).toBe(false)
    expect(entry.extras.exchange_mdd_capped).toBe(100)
  })

  it('drops it when the ranking publishes a drawdown', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('mexc_futures', raw),
      published('mexc_futures', { win_rate: 50, max_drawdown: 40 })
    ).entries[0]
    expect(entry.extras.mdd).toBe(40)
    expect('exchange_mdd_capped' in entry.extras).toBe(false)
  })

  it('carries nothing for a derived row without the key', () => {
    const { exchange_mdd_pct: _omitted, ...withoutKey } = raw
    expect(projectBoardExtras('mexc_futures', withoutKey, 30)).toEqual({})
  })
})

it('keeps the copier count, which is not a percentage and is not replaced', () => {
  const entry = overlayPublicFirstScreenRanking(
    firstScreen('some_exchange', { copiers: 14, winRate: 0.5 }),
    published('some_exchange', { win_rate: 50, max_drawdown: null })
  ).entries[0]
  expect(entry.extras).toEqual({ copier_count: 14, win_rate: 50 })
})

describe('win-rate basis (#630)', () => {
  const okx = (
    winRate: number | null,
    winRateBasis: string | null
  ): PublicProfileRankingResult => ({
    rows: [
      {
        source: 'okx_futures',
        source_trader_id: 'trader-1',
        season_id: '30D',
        rank: 3,
        roi: 40,
        win_rate: winRate,
        max_drawdown: null,
        win_rate_basis: winRateBasis,
      },
    ],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  })

  it('labels the published win rate with the published basis, and the summary shows it', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('okx_futures', {}),
      okx(60, 'profitable_days')
    ).entries[0]
    expect(entry.extras.win_rate_basis).toBe('profitable_days')
    const win = buildTraderSummaryRows(
      { winRate: entry.headlineWinRate, winRateBasis: 'profitable_days' },
      t
    ).find((row) => row.key === 'win')
    expect(win?.winRateBasis).toBe('profitable_days')
  })

  it('carries no basis without a published win rate, and never a raw board one', () => {
    const noWinRate = overlayPublicFirstScreenRanking(
      firstScreen('okx_futures', {}),
      okx(null, 'profitable_days')
    ).entries[0]
    expect('win_rate_basis' in noWinRate.extras).toBe(false)

    const raw = firstScreen('okx_futures', {})
    raw.entries[0].extras = { ...raw.entries[0].extras, win_rate_basis: 'profitable_days' }
    const perTrade = overlayPublicFirstScreenRanking(raw, okx(55, null)).entries[0]
    expect('win_rate_basis' in perTrade.extras).toBe(false)
  })
})

describe('ROI basis (#1033)', () => {
  const gtrade = (roi: number | null, roiBasis: unknown): PublicProfileRankingResult => ({
    rows: [
      {
        source: 'gtrade',
        source_trader_id: 'trader-1',
        season_id: '30D',
        rank: 3,
        roi,
        win_rate: null,
        max_drawdown: null,
        roi_basis: roiBasis,
      },
    ],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  })

  it('labels the published ROI with the published basis', () => {
    const entry = overlayPublicFirstScreenRanking(
      firstScreen('gtrade', {}),
      gtrade(40, 'peak_open_collateral_usd')
    ).entries[0]
    expect(entry.headlineRoi).toBe(40)
    expect(entry.extras.roi_basis).toBe('peak_open_collateral_usd')
  })

  it('carries no basis for an exchange ROI, an unknown label, or a missing ROI', () => {
    const exchange = overlayPublicFirstScreenRanking(firstScreen('gtrade', {}), gtrade(40, null))
    expect('roi_basis' in exchange.entries[0].extras).toBe(false)
    const unknown = overlayPublicFirstScreenRanking(
      firstScreen('gtrade', {}),
      gtrade(40, 'something_else')
    )
    expect('roi_basis' in unknown.entries[0].extras).toBe(false)
    const noRoi = overlayPublicFirstScreenRanking(
      firstScreen('gtrade', {}),
      gtrade(null, 'peak_open_collateral_usd')
    )
    expect(noRoi.entries[0].headlineRoi).toBeNull()
    expect('roi_basis' in noRoi.entries[0].extras).toBe(false)
  })

  it("never lets the observation's own labels through", () => {
    const raw = firstScreen('gtrade', {})
    raw.entries[0].extras = {
      ...raw.entries[0].extras,
      roi_basis: 'peak_open_collateral_usd',
      roi_source: 'derived_by_arena',
    }
    const published = overlayPublicFirstScreenRanking(raw, gtrade(40, null)).entries[0]
    expect('roi_basis' in published.extras).toBe(false)
    expect('roi_source' in published.extras).toBe(false)
    // No public row at all: the raw labels are stripped with the raw values.
    const withdrawn = overlayPublicFirstScreenRanking(raw, {
      rows: [],
      rankingVisibility: 'unknown',
      rankingVisibilityReason: 'public_rank_unavailable',
    }).entries[0]
    expect('roi_basis' in withdrawn.extras).toBe(false)
  })
})

describe('PnL settlement currency (#802)', () => {
  const row = (pnl: unknown, pnlCurrency: unknown): PublicProfileRankingResult => ({
    rows: [
      {
        source: 'okx_futures',
        source_trader_id: 'trader-1',
        season_id: '30D',
        rank: 3,
        roi: 40,
        pnl,
        pnl_currency: pnlCurrency,
        win_rate: null,
        max_drawdown: null,
      },
    ],
    rankingVisibility: 'partial',
    rankingVisibilityReason: 'public_period_not_published',
  })
  const headline = (result: PublicProfileRankingResult) =>
    overlayPublicFirstScreenRanking(firstScreen('okx_futures', {}), result).entries[0].headlinePnl

  it('serves the published PnL with the verified currency', () => {
    expect(headline(row(82_200.5, 'USDT'))).toEqual({ value: 82_200.5, currency: 'USDT' })
    expect(headline(row(-950, 'USDx'))).toEqual({ value: -950, currency: 'USDx' })
  })

  it('keeps the PnL unknown without a verified currency', () => {
    expect(headline(row(82_200.5, null))).toBeNull()
    expect(headline(row(82_200.5, undefined))).toBeNull()
    expect(headline(row(82_200.5, 'usdt'))).toBeNull()
    expect(headline(row(82_200.5, 'BTC'))).toBeNull()
  })

  it('never labels a missing or non-finite PnL', () => {
    expect(headline(row(null, 'USDT'))).toBeNull()
    expect(headline(row(Number.NaN, 'USDT'))).toBeNull()
    expect(headline(row('82200', 'USDT'))).toBeNull()
  })

  it('never takes a currency from the raw board RPC', () => {
    const fs = firstScreen('okx_futures', { currency: 'USDT', pnl: 1 })
    expect(
      overlayPublicFirstScreenRanking(fs, {
        rows: [],
        rankingVisibility: 'unknown',
        rankingVisibilityReason: 'public_rank_unavailable',
      }).entries[0].headlinePnl
    ).toBeNull()
  })
})
