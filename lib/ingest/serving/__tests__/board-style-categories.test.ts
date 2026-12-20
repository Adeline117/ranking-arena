/**
 * #1621 PR-B1: a native MEXC / Gate / XT board stores each trader's unified
 * style categories in arena.traders.meta; no other source and no derived
 * board does.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ParsedLeaderboardRow, SourceRow } from '../../core/types'

const baselineQuery = jest.fn()
const clientQuery = jest.fn()

jest.mock('../../db', () => ({
  getIngestPool: () => ({ query: baselineQuery }),
  ingestClientConnect: jest.fn(async () => ({ query: clientQuery, release: jest.fn() })),
}))

import {
  STYLE_CATEGORIES_AT_META_KEY,
  STYLE_CATEGORIES_META_KEY,
  boardStyleCategories,
  categorizesBoardStyle,
  withBoardStyleCategories,
} from '../board-style-categories'
import {
  publishDerivedLeaderboardSnapshot,
  publishLeaderboardSnapshotInTransaction,
} from '../publish'
import type { IngestQueryExecutor } from '../../db'

type Dict = Record<string, unknown>

function fixtureRows(fixture: string, path: string[]): Dict[] {
  let value: unknown = JSON.parse(
    readFileSync(join(process.cwd(), 'lib/ingest/adapters', fixture), 'utf8')
  )
  for (const key of path) value = (value as Dict)[key]
  return value as Dict[]
}

const mexcRaw = (...contents: string[]) => ({ tags: contents.map((content) => ({ content })) })
const gateRaw = (...names: string[]) => ({
  label_info: { text: names.map((label_name) => ({ label_name })) },
})
const xtRaw = (...labels: string[]) => ({ label: labels })

function row(id: string, raw: Dict, traderMeta?: Dict): ParsedLeaderboardRow {
  return {
    exchangeTraderId: id,
    rank: 1,
    nickname: null,
    avatarUrlOrigin: null,
    walletAddress: null,
    traderKind: 'human',
    botStrategy: null,
    headlineRoi: 1,
    headlinePnl: 2,
    headlineWinRate: null,
    raw,
    ...(traderMeta ? { traderMeta } : {}),
  }
}

describe('boardStyleCategories', () => {
  it('categorizes MEXC, Gate and XT rows, one key per dimension', () => {
    expect(
      boardStyleCategories(
        'mexc_futures',
        mexcRaw('Day Trading', 'High Frequency', 'High-Risk High-Return')
      )
    ).toEqual({ holding: 'intraday', frequency: 'high_frequency', leverage: 'high_leverage' })
    expect(boardStyleCategories('gate_futures', gateRaw('短线', '保守'))).toEqual({
      holding: 'short_term',
      risk: 'conservative',
    })
    expect(boardStyleCategories('gate_cfd', gateRaw('高频'))).toEqual({
      frequency: 'high_frequency',
    })
    expect(boardStyleCategories('xt_futures', xtRaw(' Short term', 'Aggressive'))).toEqual({
      holding: 'short_term',
      risk: 'aggressive',
    })
    expect(boardStyleCategories('xt_spot', xtRaw('Conservative'))).toEqual({
      risk: 'conservative',
    })
  })

  it('reads the recorded board fixtures', () => {
    // MEXC row 0: High-Risk High-Return, Short-Term Holding, Low Frequency (dimension only).
    const mexc = fixtureRows('mexc/__tests__/fixtures/traders-v2-p1.json', ['data', 'content'])
    expect(boardStyleCategories('mexc_futures', mexc[0])).toEqual({
      holding: 'short_term',
      leverage: 'high_leverage',
    })
    for (const [source, fixture, path] of [
      ['gate_futures', 'gate/__tests__/fixtures/leaderboard-fut-p1.json', ['data', 'list']],
      ['xt_futures', 'xt/__tests__/fixtures/leaderboard-fut-30.json', ['result', 'items']],
    ] as const) {
      const rows = fixtureRows(fixture, [...path])
      const categorized = rows.filter(
        (raw) => Object.keys(boardStyleCategories(source, raw) ?? {}).length > 0
      )
      expect(categorized.length).toBeGreaterThan(0)
    }
  })

  it('omits a dimension whose labels conflict', () => {
    expect(boardStyleCategories('xt_futures', xtRaw('Short term', 'Long term'))).toEqual({})
    expect(boardStyleCategories('gate_futures', gateRaw('保守', '激进', '高频'))).toEqual({
      frequency: 'high_frequency',
    })
    expect(
      boardStyleCategories('mexc_futures', mexcRaw('High-Risk High-Return', 'Conservative'))
    ).toEqual({})
  })

  it('drops unknown labels and is empty when nothing maps', () => {
    expect(boardStyleCategories('mexc_futures', mexcRaw('Altcoins', 'Something New'))).toEqual({})
    expect(boardStyleCategories('gate_futures', gateRaw('涨粉之星', '新标签', '短线'))).toEqual({
      holding: 'short_term',
    })
    expect(boardStyleCategories('xt_futures', {})).toEqual({})
    expect(boardStyleCategories('xt_futures', null)).toEqual({})
  })

  it('is null for every other source, Bitget and HTX included', () => {
    for (const source of ['bitget_futures', 'htx_futures', 'binance_futures', 'hyperliquid']) {
      expect(categorizesBoardStyle(source)).toBe(false)
      expect(boardStyleCategories(source, xtRaw('Short term'))).toBeNull()
    }
  })
})

describe('withBoardStyleCategories', () => {
  it('merges categories and the board time into traderMeta, keeping other keys', () => {
    const [out] = withBoardStyleCategories('xt_futures', 30, '2026-12-19 10:00:00+00', [
      row('a', xtRaw('Aggressive'), { portfolio_id: 'p1' }),
    ])
    expect(out.traderMeta).toEqual({
      portfolio_id: 'p1',
      [STYLE_CATEGORIES_META_KEY]: { risk: 'aggressive' },
      [STYLE_CATEGORIES_AT_META_KEY]: '2026-12-19 10:00:00+00',
    })
  })

  it('writes an empty object when nothing maps, so stale categories are replaced', () => {
    const [out] = withBoardStyleCategories('mexc_futures', 7, 't', [row('a', mexcRaw('Altcoins'))])
    expect(out.traderMeta).toEqual({
      [STYLE_CATEGORIES_META_KEY]: {},
      [STYLE_CATEGORIES_AT_META_KEY]: 't',
    })
  })

  it('returns other sources unchanged', () => {
    const rows = [row('a', xtRaw('Aggressive'))]
    expect(withBoardStyleCategories('hyperliquid', 7, 't', rows)).toBe(rows)
  })
})

describe('board publication writes the categories to arena.traders.meta', () => {
  const SCRAPED_AT = '2026-12-19 16:00:00.000000+00'

  beforeEach(() => {
    jest.clearAllMocks()
    baselineQuery.mockResolvedValue({ rows: [] })
    clientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO arena.leaderboard_snapshots')) {
        return { rows: [{ id: 90, scraped_at: SCRAPED_AT }], rowCount: 1 }
      }
      const json = (params ?? []).find(
        (v): v is string => typeof v === 'string' && v.startsWith('[')
      )
      const rows = json ? (JSON.parse(json) as Array<{ exchange_trader_id: string }>) : []
      if (sql.includes('INSERT INTO arena.traders')) {
        return {
          rows: rows.map((r, i) => ({ id: i + 1, exchange_trader_id: r.exchange_trader_id })),
          rowCount: rows.length,
        }
      }
      if (sql.includes('arena.record_derived_leaderboard_evidence')) {
        return {
          rows: [
            {
              recorded_snapshot_id: 90,
              recorded_eligible_count: 1,
              recorded_entry_count: 1,
              replayed: false,
            },
          ],
          rowCount: 1,
        }
      }
      if (
        sql.includes('INSERT INTO arena.leaderboard_entries') ||
        sql.includes('INSERT INTO arena.trader_stats')
      ) {
        return { rows: [], rowCount: rows.length }
      }
      return { rows: [], rowCount: 0 }
    })
  })

  function source(slug: string): SourceRow {
    return {
      id: 11,
      slug,
      currency: 'USDT',
      expected_count: null,
      timeframes_native: [7],
      timeframes_derived: [30, 90],
    } as unknown as SourceRow
  }

  function traderMetaWritten(): Array<Dict | null> {
    const call = clientQuery.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO arena.traders')
    )
    const json = (call?.[1] as unknown[]).find(
      (v): v is string => typeof v === 'string' && v.startsWith('[')
    ) as string
    return (JSON.parse(json) as Array<{ trader_meta: Dict | null }>).map((r) => r.trader_meta)
  }

  async function publishNative(slug: string, raw: Dict) {
    await publishLeaderboardSnapshotInTransaction(
      { query: clientQuery } as unknown as IngestQueryExecutor,
      {
        src: source(slug),
        timeframe: 7,
        rows: [row('t1', raw)],
        rejects: [],
        rawObjectId: 1,
        expectedCountOverride: 1,
      },
      jest.fn(async () => undefined)
    )
  }

  it('a native MEXC board stores categories with the board time', async () => {
    await publishNative('mexc_futures', mexcRaw('Day Trading', 'Conservative'))
    expect(traderMetaWritten()).toEqual([
      {
        [STYLE_CATEGORIES_META_KEY]: { holding: 'intraday', leverage: 'low_leverage' },
        [STYLE_CATEGORIES_AT_META_KEY]: SCRAPED_AT,
      },
    ])
  })

  it('a derived board leaves the stored categories alone', async () => {
    await publishDerivedLeaderboardSnapshot({
      src: source('mexc_futures'),
      timeframe: 30,
      rows: [row('t1', mexcRaw('Day Trading'))],
      rejects: [],
      expectedCountOverride: 1,
      countBaselineGeneration: 'derived-native-eligibility-v1',
      observationCycleId: 'derive:mexc_futures:1',
      scrapedAt: SCRAPED_AT,
      evidence: {
        cohortSnapshotIds: [1001],
        sortMetric: 'roi',
        entries: new Map([['t1', { traderId: 1, profileAttemptSeq: 11, metrics: ['roi', 'pnl'] }]]),
      },
    })
    expect(traderMetaWritten()).toEqual([null])
  })

  it('another source writes no categories', async () => {
    await publishNative('hyperliquid', xtRaw('Aggressive'))
    expect(traderMetaWritten()).toEqual([null])
  })
})
