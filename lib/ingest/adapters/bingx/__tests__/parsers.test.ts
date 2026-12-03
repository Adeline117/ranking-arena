import { readFileSync } from 'fs'
import { join } from 'path'
import {
  bingxPerTfExtras,
  isBingxAccountId,
  parseBingxAccountId,
  parseBingxLeaderboardPage,
} from '../parsers'
import type { ParseCtx } from '../../../core/types'

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'))
}

const ctx: ParseCtx = {
  sourceSlug: 'bingx_futures',
  currency: 'USDT',
  tfLabelMap: {},
  scrapedAt: '2026-06-11T00:00:00.000Z',
  meta: {},
}

/** The adapter stores RAW as {search, timeframe}; tests mirror that envelope. */
const wrapped = (tf: number): unknown => ({ search: fixture('search.json'), timeframe: tf })

describe('parseBingxLeaderboardPage', () => {
  it('parses trader/search rows for the 30d timeframe', () => {
    const page = parseBingxLeaderboardPage(wrapped(30), ctx)
    expect(page.reportedTotal).toBe(2008)
    expect(page.rows.length).toBe(3)
    const first = page.rows[0]
    expect(first.exchangeTraderId).toBe('1998800000134045')
    expect(first.rank).toBe(1)
    expect(first.nickname).toBeTruthy()
    expect(first.traderKind).toBe('human')
    // strRecent30DaysRate "+1,052.28%" → 1052.28
    expect(first.headlineRoi).toBeCloseTo(1052.28, 2)
    // cumulativeProfitLoss30d
    expect(first.headlinePnl).toBeCloseTo(126.27, 2)
    // winRate30d 1 → 100%
    expect(first.headlineWinRate).toBeCloseTo(100, 5)
    // Board-backfill: per-TF mdd/sharpe + TF-independent AUM/copiers → trader_stats
    expect(typeof first.headlineMdd).toBe('number')
    expect(typeof first.headlineSharpe).toBe('number')
    expect(typeof first.headlineAum).toBe('number')
    expect(typeof first.headlineCopierCount).toBe('number')
    // Rich rankStat extras → trader_stats.extras (registry/meta-strip surfaced)
    expect(first.headlineExtras && typeof first.headlineExtras).toBe('object')
    expect(Object.keys(first.headlineExtras ?? {}).length).toBeGreaterThan(0)
    // apiIdentity routing fact on traderMeta (TF-independent) — EXACT value from
    // traderAccountGradeVO.uidAndApi (…211), not the float-truncated number (…200).
    expect(first.traderMeta).toMatchObject({ bingx_api_identity: '1579905006518878211' })
    // per-TF risk rating: NOT on traderMeta (TF-independent), but IS wired into
    // per-TF headlineExtras (spec §11.12 — was previously dropped, only in raw)
    expect(first.traderMeta?.risk_rating).toBeUndefined()
    expect((first.headlineExtras as { risk_rating?: number })?.risk_rating).toBe(7)
    expect((first.raw as { rankStat: { riskLevel30Days: string } }).rankStat.riskLevel30Days).toBe(
      '7'
    )
    // Phase A: lifetime_trades from totalTransactions; pnl_ratio omitted when
    // pnlRateU is "+∞" (no-loss trader) — NULL-collapse, never a bad value.
    const fe = first.headlineExtras as Record<string, number | undefined>
    expect(fe.lifetime_trades).toBe(8)
    expect(fe.pnl_ratio).toBeUndefined() // row0 pnlRateU = "+∞"
    // 逐图核对 image62: profile-block fields promoted from board rankStat.
    expect(fe.principal).toBeCloseTo(138.27, 2) // equity
    expect(fe.avg_hold_time_hours).toBeCloseTo(9.06, 1) // avgHoldTime 32614s / 3600
    expect(fe.copier_count_history).toBe(14) // strAccFollowerNum (cumulative)
    expect(fe.trader_tenure_days).toBe(9) // daysSinceBecameTrader
    expect(fe.loss_trades).toBe(1) // lossCount
    expect(fe.max_copier_slots).toBe(2000) // maxFollowerNum
    expect(fe.copier_growth_30d).toBe(2) // recent30DayFollowerNumChange
    expect(fe.total_earnings).toBeCloseTo(108.33, 2) // totalEarnings "+108.33"
    // row1 has a finite pnlRateU → pnl_ratio surfaces
    expect((page.rows[1].headlineExtras as { pnl_ratio?: number }).pnl_ratio).toBeCloseTo(0.8997, 3)
  })

  it('selects the correct TF fields for 7d vs 90d', () => {
    const p7 = parseBingxLeaderboardPage(wrapped(7), ctx)
    const p90 = parseBingxLeaderboardPage(wrapped(90), ctx)
    // strRecent7DaysRate "+31.08%" vs strRecent90DaysRate "+1,052.28%"
    expect(p7.rows[0].headlineRoi).toBeCloseTo(31.08, 2)
    expect(p90.rows[0].headlineRoi).toBeCloseTo(1052.28, 2)
  })

  it('returns empty on malformed legacy envelopes', () => {
    expect(parseBingxLeaderboardPage({ search: {}, timeframe: 30 }, ctx).rows).toHaveLength(0)
    expect(
      parseBingxLeaderboardPage({ search: { data: { result: 'x' } }, timeframe: 30 }, ctx).rows
    ).toHaveLength(0)
  })

  it('recovers EXACT 19-digit uid + apiIdentity from uidAndApi (not the float-truncated numbers)', () => {
    // Real snowflake IDs > 2^53: the bare JSON numbers arrive already truncated
    // (…299 → …300). uidAndApi carries the exact string form.
    const search = {
      data: {
        total: 1,
        result: [
          {
            trader: {
              uid: 1316650541126967300, // truncated (real ends …299)
              nickName: 'Precise',
            },
            // uidAndApi lives on traderAccountGradeVO (verified live 2026-07-02)
            traderAccountGradeVO: { uidAndApi: '1316650541126967299_1413302534032539651' },
            rankStat: { apiIdentity: 1413302534032539600, strRecent30DaysRate: '+1%' }, // truncated
          },
        ],
      },
    }
    const page = parseBingxLeaderboardPage({ search, timeframe: 30 }, ctx)
    expect(page.rows[0].exchangeTraderId).toBe('1316650541126967299') // exact, not …300
    expect(page.rows[0].traderMeta).toMatchObject({
      bingx_api_identity: '1413302534032539651', // exact, not …600
    })
  })

  it('falls back to uidStr / apiIdentity when uidAndApi is absent', () => {
    const search = {
      data: {
        result: [
          { trader: { uid: 123, uidStr: '123', nickName: 'X' }, rankStat: { apiIdentity: 999 } },
        ],
      },
    }
    const page = parseBingxLeaderboardPage({ search, timeframe: 30 }, ctx)
    expect(page.rows[0].exchangeTraderId).toBe('123')
    expect(page.rows[0].traderMeta).toMatchObject({ bingx_api_identity: '999' })
  })
})

describe('parseBingxAccountId', () => {
  it('splits an account id without going through Number', () => {
    // 19-digit snowflakes: Number would round both parts.
    expect(parseBingxAccountId('1316650541126967299_1413302534032539651')).toEqual({
      uid: '1316650541126967299',
      apiIdentity: '1413302534032539651',
    })
    // A short apiIdentity is a real value on the board, not a malformed id.
    expect(parseBingxAccountId('1998800000134045_0')).toEqual({
      uid: '1998800000134045',
      apiIdentity: '0',
    })
    expect(isBingxAccountId('1998800000134045_0')).toBe(true)
  })

  it.each([
    ['a bare uid', '1316650541126967299'],
    ['two underscores', '1_2_3'],
    ['a missing part', '1316650541126967299_'],
    ['a leading underscore', '_1413302534032539651'],
    ['a non-digit', '13166505411269672a9_1413302534032539651'],
    ['a sign', '-1_2'],
    ['a decimal', '1.5_2'],
    ['surrounding space', ' 1_2 '],
    ['an exponent', '1e3_2'],
    ['an over-long part', `${'9'.repeat(21)}_1`],
    ['the empty string', ''],
  ])('refuses %s', (_label, value) => {
    expect(() => parseBingxAccountId(value)).toThrow('account id must be')
    expect(isBingxAccountId(value)).toBe(false)
  })

  it.each([[null], [undefined], [1316650541126967300], [{ uid: '1', apiIdentity: '2' }]])(
    'refuses the non-string %p',
    (value) => {
      expect(() => parseBingxAccountId(value)).toThrow(TypeError)
    }
  )
})

describe('parseBingxLeaderboardPage (verbatim attempt-bound response)', () => {
  const verbatim = (): {
    code: number
    data: { total: number; result: Array<Record<string, any>> }
  } => JSON.parse(JSON.stringify(fixture('search.json')))
  const tfCtx = (timeframe: 7 | 30 | 90): ParseCtx => ({ ...ctx, timeframe })

  it('ranks the account: the id is uidAndApi, exactly as reported', () => {
    const page = parseBingxLeaderboardPage(verbatim(), tfCtx(30))
    expect(page.reportedTotal).toBe(2008)
    expect(page.rows.map((row) => row.exchangeTraderId)).toEqual([
      '1998800000134045_1579905006518878211',
      '1008592982928216072_1515901125054083076',
      '1290153421976338434_1485661018400702470',
    ])
    // Exact apiIdentity (…211), not the rounded bare number (…200).
    expect(page.rows[0].traderMeta).toEqual({ bingx_api_identity: '1579905006518878211' })
    expect(page.rows[0].headlineRoi).toBeCloseTo(1052.28, 2)
    expect(page.rows[0].headlinePnl).toBeCloseTo(126.27, 2)
  })

  it('keeps two accounts of one user as two traders', () => {
    const payload = verbatim()
    const second = JSON.parse(JSON.stringify(payload.data.result[0]))
    second.traderAccountGradeVO.uidAndApi = '1998800000134045_1579905006518878999'
    payload.data.result.push(second)
    const ids = parseBingxLeaderboardPage(payload, tfCtx(30)).rows.map((r) => r.exchangeTraderId)
    expect(ids).toContain('1998800000134045_1579905006518878211')
    expect(ids).toContain('1998800000134045_1579905006518878999')
    expect(new Set(ids).size).toBe(4)
  })

  it('reads each window from its own fields and claims that field path', () => {
    const p7 = parseBingxLeaderboardPage(verbatim(), tfCtx(7))
    const p90 = parseBingxLeaderboardPage(verbatim(), tfCtx(90))
    expect(p7.rows[0].headlineRoi).toBeCloseTo(31.08, 2)
    expect(p90.rows[0].headlineRoi).toBeCloseTo(1052.28, 2)
    expect(p7.rows[0].headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.result[].rankStat.strRecent7DaysRate' },
      pnl: { fieldPath: 'data.result[].rankStat.cumulativeProfitLoss7d' },
    })
    expect(p90.rows[0].headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.result[].rankStat.strRecent90DaysRate' },
      pnl: { fieldPath: 'data.result[].rankStat.cumulativeProfitLoss90d' },
    })
    // Same members in the same order: 7D/90D are not separately ranked boards.
    expect(p7.rows.map((r) => r.exchangeTraderId)).toEqual(p90.rows.map((r) => r.exchangeTraderId))
  })

  it('claims no source for a metric the row does not carry', () => {
    const payload = verbatim()
    delete payload.data.result[0].rankStat.cumulativeProfitLoss30d
    const row = parseBingxLeaderboardPage(payload, tfCtx(30)).rows[0]
    expect(row.headlinePnl).toBeNull()
    expect(row.headlineMetricSources).toEqual({
      roi: { fieldPath: 'data.result[].rankStat.strRecent30DaysRate' },
    })
  })

  it('accepts the empty page past the end', () => {
    const page = parseBingxLeaderboardPage(
      { code: 0, data: { result: [], total: 1091 } },
      tfCtx(30)
    )
    expect(page.rows).toEqual([])
    expect(page.reportedTotal).toBe(1091)
  })

  it.each([
    [
      'a missing traderAccountGradeVO',
      (row: Record<string, any>) => delete row.traderAccountGradeVO,
    ],
    [
      'a bare-uid uidAndApi',
      (row: Record<string, any>) => (row.traderAccountGradeVO.uidAndApi = '1998800000134045'),
    ],
    [
      'a numeric uidAndApi',
      (row: Record<string, any>) => (row.traderAccountGradeVO.uidAndApi = 19988),
    ],
  ])('fails the page on %s instead of falling back to the rounded uid', (_label, corrupt) => {
    const payload = verbatim()
    corrupt(payload.data.result[1])
    expect(() => parseBingxLeaderboardPage(payload, tfCtx(30))).toThrow('account id must be')
  })

  it('fails closed without a window, on a non-success envelope and without data.result', () => {
    expect(() => parseBingxLeaderboardPage(verbatim(), ctx)).toThrow('needs the 7d, 30d or 90d')
    expect(() => parseBingxLeaderboardPage({ code: 100003, data: null }, tfCtx(30))).toThrow(
      'response code 100003'
    )
    expect(() => parseBingxLeaderboardPage({}, tfCtx(30))).toThrow('response code undefined')
    expect(() => parseBingxLeaderboardPage({ code: 0, data: {} }, tfCtx(30))).toThrow(
      'must contain data.result'
    )
  })
})

describe('bingxPerTfExtras', () => {
  it('extracts per-TF sharpe/mdd/risk', () => {
    const row = (
      fixture('search.json') as { data: { result: Array<{ rankStat: Record<string, unknown> }> } }
    ).data.result[0].rankStat
    const e30 = bingxPerTfExtras(row, 30)
    expect(e30.sharpe).toBeCloseTo(-0.94, 2)
    expect(e30.mdd).toBeCloseTo(52.63, 1)
    expect(e30.risk_rating).toBe(7)
  })
})
