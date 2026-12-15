/**
 * gTrade derived ROI (#958/#959): window realized net PnL ÷ peak open
 * collateral (USD). Synthetic rows keep the arithmetic checkable by hand; the
 * last case replays the real 2026-06-12 fixture.
 */

import { readFileSync } from 'fs'
import { join } from 'path'
import { GTRADE_ROI_BASIS, gtradePeakOpenCollateralUsd, parseGtradeProfile } from '../parsers'
import type { ParseCtx } from '../../../core/types'

const ctx: ParseCtx = {
  sourceSlug: 'gtrade',
  currency: 'USDC',
  tfLabelMap: {},
  scrapedAt: '2026-06-12T00:00:00.000Z',
  meta: {},
}
const AS_OF = Date.parse(ctx.scrapedAt)
const DAY_MS = 86_400_000
const WINDOW_7D = AS_OF - 7 * DAY_MS

let nextId = 1
function row(
  action: string,
  daysAgo: number,
  tradeIndex: number,
  size: number,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: nextId++,
    date: new Date(AS_OF - daysAgo * DAY_MS).toISOString(),
    pair: 'BTC/USD',
    action,
    collateralIndex: 3,
    tradeIndex,
    size,
    collateralPriceUsd: 1,
    collateralDelta: null,
    pnl_net: 0,
    ...extra,
  }
}

function profileRaw(trades: Array<Record<string, unknown>>, timeframe: number, exhausted = true) {
  const startTimeMs = AS_OF - 90 * DAY_MS
  // The adapter stores pages newest→oldest.
  const data = [...trades].sort((a, b) => (b.id as number) - (a.id as number))
  return {
    stats: {},
    timeframe,
    tradesFetchState: 'fetched',
    tradesFetchReason: exhausted ? 'exhausted' : 'page_cap',
    tradesSnapshot: {
      schemaVersion: 3,
      rawPages: [
        {
          pageIndex: 1,
          requestCursor: null,
          requestStartTimeMs: startTimeMs,
          requestEndTimeMs: AS_OF,
          url: 'https://gtrade.test/history',
          response: {
            data,
            pagination: {
              hasMore: !exhausted,
              nextCursor: exhausted ? null : data.at(-1)?.id,
              limit: 1_000,
            },
          },
        },
      ],
      meta: { asOfTimeMs: AS_OF, horizonStartTimeMs: startTimeMs },
      trades: [],
    },
  }
}

beforeEach(() => {
  nextId = 1
})

describe('gtradePeakOpenCollateralUsd', () => {
  it('tracks open, increase, decrease, leverage update and every close kind', () => {
    const rows = [
      row('TradeOpenedMarket', 6, 1, 1_000),
      row('TradePosSizeIncrease', 5.5, 1, 1_500, { collateralDelta: 500 }),
      row('TradeOpenedLimit', 5, 2, 2_000), // concurrent: 1,500 + 2,000 = 3,500 (peak)
      row('TradePosSizeDecrease', 4.5, 1, 600, { collateralDelta: -900, pnl_net: 50 }),
      row('TradeLeverageUpdate', 4, 2, 2_200, { collateralDelta: 200 }), // 600 + 2,200
      row('TradePosPnlRealized', 3.5, 2, 2_200, { pnl_net: 10 }),
      row('TradeClosedTP', 3, 1, 600, { pnl_net: 20 }),
      row('TradeClosedSL', 2.5, 2, 2_200, { pnl_net: -30 }),
      row('TradeOpenedMarket', 2, 3, 300),
      row('TradeClosedLIQ', 1.5, 3, 300, { pnl_net: -300 }),
      row('TradeOpenedMarket', 1, 4, 400),
      row('TradeClosedMarket', 0.5, 4, 400, { pnl_net: 40 }),
    ]
    expect(gtradePeakOpenCollateralUsd(rows, WINDOW_7D)).toEqual({
      ok: true,
      peakUsd: 3_500,
      openingUsd: 0,
      inferredOpeningPositions: 0,
    })
  })

  // #1189: ids are not monotonic in date and rows arrive newest first.
  it('replays by time, not by id; same-second rows in the reverse of the answered order', () => {
    const at = (daysAgo: number, id: number, extra: Record<string, unknown>) => ({
      ...extra,
      id,
      date: new Date(AS_OF - daysAgo * DAY_MS).toISOString(),
    })
    // Chronologically: open A (1000), close A, open B (400). By id the close
    // of A would come last and the two positions would overlap (peak 1400).
    const newestFirst = [
      at(1, 5, row('TradeOpenedMarket', 0, 2, 400)),
      at(2, 900, row('TradeClosedMarket', 0, 1, 1000)),
      at(2, 7, row('TradeOpenedMarket', 0, 1, 1000)),
    ]
    expect(gtradePeakOpenCollateralUsd(newestFirst, WINDOW_7D)).toMatchObject({
      ok: true,
      peakUsd: 1000,
    })
  })

  it('a list whose ids fall strictly replays exactly as it did by id', () => {
    // The only shape the former id-order check accepted: newest first, ids
    // strictly falling, including two rows inside one second.
    const newestFirst = [
      { ...row('TradeClosedMarket', 1, 2, 300), id: 40 },
      { ...row('TradeOpenedMarket', 2, 2, 300), id: 30 },
      { ...row('TradeClosedMarket', 2, 1, 1000), id: 20 },
      { ...row('TradeOpenedMarket', 3, 1, 1000), id: 10 },
    ]
    // By id: open 1 (1000), close 1, open 2 (300), close 2. The close and the
    // open of day 2 share one second; id order puts the close first.
    expect(gtradePeakOpenCollateralUsd(newestFirst, WINDOW_7D)).toMatchObject({
      ok: true,
      peakUsd: 1000,
    })
  })

  it('does not add sequential positions together', () => {
    const rows = [
      row('TradeOpenedMarket', 6, 1, 500),
      row('TradeClosedMarket', 5, 1, 500, { pnl_net: 100 }),
      row('TradeOpenedMarket', 4, 2, 500),
      row('TradeClosedMarket', 3, 2, 500, { pnl_net: 100 }),
    ]
    const basis = gtradePeakOpenCollateralUsd(rows, WINDOW_7D)
    expect(basis).toMatchObject({ ok: true, peakUsd: 500 })
  })

  it('converts collateral units to USD with the row price', () => {
    const rows = [row('TradeOpenedMarket', 2, 1, 2, { collateralPriceUsd: 3_000 })]
    expect(gtradePeakOpenCollateralUsd(rows, WINDOW_7D)).toMatchObject({ ok: true, peakUsd: 6_000 })
  })

  it('counts a closing position at the close price before removing it', () => {
    // 1 unit of a non-stable collateral: $2,000 at open, $3,000 at close.
    const rows = [
      row('TradeOpenedMarket', 6, 1, 1, { collateralPriceUsd: 2_000 }),
      row('TradeClosedMarket', 5, 1, 1, { collateralPriceUsd: 3_000, pnl_net: 0.1 }),
    ]
    expect(gtradePeakOpenCollateralUsd(rows, WINDOW_7D)).toMatchObject({ ok: true, peakUsd: 3_000 })
  })

  it('uses rows older than the window only for the opening state', () => {
    const rows = [
      row('TradeOpenedMarket', 20, 1, 9_000), // opened and closed before the window
      row('TradeClosedMarket', 15, 1, 9_000, { pnl_net: 1 }),
      row('TradeOpenedMarket', 10, 2, 700), // still open at window start
      row('TradeClosedMarket', 3, 2, 700, { pnl_net: 70 }),
    ]
    expect(gtradePeakOpenCollateralUsd(rows, WINDOW_7D)).toEqual({
      ok: true,
      peakUsd: 700,
      openingUsd: 700,
      inferredOpeningPositions: 0,
    })
  })

  it('a 90D window sees the open row of a position opened inside the 180-day horizon', () => {
    const rows = [
      row('TradeOpenedMarket', 120, 1, 800), // before the 90D window, inside the horizon
      row('TradeOpenedMarket', 100, 2, 5_000), // never touched again: still counted as held
      row('TradeClosedMarket', 10, 1, 800, { pnl_net: 80 }),
    ]
    expect(gtradePeakOpenCollateralUsd(rows, AS_OF - 90 * DAY_MS)).toEqual({
      ok: true,
      peakUsd: 5_800,
      openingUsd: 5_800,
      inferredOpeningPositions: 0,
    })
  })

  it('infers the opening collateral of positions opened before the fetched horizon', () => {
    const rows = [
      // close: collateral before = size
      row('TradeClosedMarket', 6, 1, 1_000, { pnl_net: 10 }),
      // decrease: collateral before = size − delta = 400 + 600
      row('TradePosSizeDecrease', 6, 2, 400, { collateralDelta: -600, pnl_net: 5 }),
      // collateral-neutral action: before = size
      row('TradePosPnlRealized', 6, 3, 250, { pnl_net: 5 }),
    ]
    expect(gtradePeakOpenCollateralUsd(rows, WINDOW_7D)).toEqual({
      ok: true,
      peakUsd: 2_250,
      openingUsd: 2_250,
      inferredOpeningPositions: 3,
    })
  })

  it.each([
    ['unknown_action', row('TradeSomethingNew', 1, 1, 100)],
    ['missing_collateral_size', row('TradeOpenedMarket', 1, 1, 100, { size: null })],
    [
      'missing_collateral_price_usd',
      row('TradeOpenedMarket', 1, 1, 100, { collateralPriceUsd: 0 }),
    ],
    ['missing_position_identity', row('TradeOpenedMarket', 1, 1, 100, { tradeIndex: null })],
    ['missing_collateral_delta', row('TradePosSizeDecrease', 1, 1, 100)],
    [
      'negative_opening_collateral',
      row('TradePosSizeIncrease', 1, 1, 100, { collateralDelta: 500 }),
    ],
  ])('refuses to guess: %s', (reason, bad) => {
    expect(gtradePeakOpenCollateralUsd([bad], WINDOW_7D)).toEqual({ ok: false, reason })
  })
})

describe('parseGtradeProfile derived ROI', () => {
  it('reports realized net PnL over peak open collateral, labelled as derived', () => {
    const trades = [
      row('TradeOpenedMarket', 6, 1, 1_000),
      row('TradeOpenedMarket', 5, 2, 1_000), // peak 2,000
      row('TradeClosedMarket', 4, 1, 1_000, { pnl_net: 300 }),
      row('TradeClosedMarket', 3, 2, 1_000, { pnl_net: -100 }),
    ]
    const s = parseGtradeProfile(profileRaw(trades, 7), ctx).stats[0]
    expect(s.pnl).toBeCloseTo(200, 9)
    expect(s.roi).toBeCloseTo(10, 9) // 200 / 2,000
    expect(s.extras).toMatchObject({
      roi_basis: GTRADE_ROI_BASIS,
      roi_source: 'derived_by_arena',
      pnl_includes_unrealized: false,
      gtrade_peak_open_collateral_usd: 2_000,
      gtrade_opening_collateral_usd: 0,
      gtrade_inferred_opening_positions: 0,
      gtrade_roi_incomplete_reason: null,
    })
  })

  it('a losing trader gets a negative ROI', () => {
    const trades = [
      row('TradeOpenedMarket', 6, 1, 1_000),
      row('TradeClosedLIQ', 5, 1, 1_000, { pnl_net: -1_000 }),
    ]
    expect(parseGtradeProfile(profileRaw(trades, 7), ctx).stats[0].roi).toBeCloseTo(-100, 9)
  })

  it('keeps PnL but leaves ROI NULL when the basis cannot be accounted for', () => {
    const trades = [
      row('TradeOpenedMarket', 6, 1, 1_000),
      row('TradeClosedMarket', 5, 1, 1_000, { pnl_net: 50 }),
      row('TradeSomethingNew', 4, 2, 100),
    ]
    const s = parseGtradeProfile(profileRaw(trades, 7), ctx).stats[0]
    expect(s.pnl).toBeCloseTo(50, 9)
    expect(s.roi).toBeNull()
    expect(s.extras.gtrade_roi_incomplete_reason).toBe('unknown_action')
    expect(s.extras.roi_basis).toBeUndefined()
  })

  it('leaves ROI NULL when there was no capital in the window', () => {
    const s = parseGtradeProfile(profileRaw([], 7), ctx).stats[0]
    expect(s.roi).toBeNull()
    expect(s.extras.gtrade_roi_incomplete_reason).toBe('zero_capital_basis')
  })

  it('leaves ROI NULL when the trades window was not fetched to the end', () => {
    const trades = [row('TradeOpenedMarket', 6, 1, 1_000)]
    const s = parseGtradeProfile(profileRaw(trades, 7, false), ctx).stats[0]
    expect(s.pnl).toBeNull()
    expect(s.roi).toBeNull()
    expect(s.extras.gtrade_roi_incomplete_reason).toBe('window_prefix_not_covered')
  })

  it('replays the real fixture: every row is accounted for and ROI is finite', () => {
    const bundle = JSON.parse(
      readFileSync(join(__dirname, 'fixtures', 'profile-bundle.json'), 'utf8')
    ) as { stats: unknown; trades: { data: Array<Record<string, unknown>> } }
    const raw = profileRaw(bundle.trades.data, 7)
    raw.stats = bundle.stats as Record<string, never>
    const s = parseGtradeProfile(raw, ctx).stats[0]
    const peak = s.extras.gtrade_peak_open_collateral_usd as number
    expect(s.extras.gtrade_roi_incomplete_reason).toBeNull()
    expect(peak).toBeGreaterThan(0)
    expect(s.roi).toBeCloseTo((214258.186053 / peak) * 100, 4)
  })
})
