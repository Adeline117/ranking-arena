import type { SourceRow } from '../../core/types'
import type { IngestQueryExecutor } from '../../db'

const baselineQuery = jest.fn()
const clientQuery = jest.fn()

jest.mock('../../db', () => ({
  getIngestPool: () => ({ query: baselineQuery }),
  ingestClientConnect: jest.fn(async () => ({ query: clientQuery, release: jest.fn() })),
}))

import {
  PUBLISH_ROW_CHUNK,
  publishLeaderboardSnapshotInTransaction,
  publishRowChunks,
} from '../publish'

const src = {
  id: 11,
  slug: 'hyperliquid',
  currency: 'USDC',
  expected_count: null,
  timeframes_native: [7, 30],
  timeframes_derived: [90],
} as unknown as SourceRow

function boardRows(count: number, idOf: (i: number) => string = (i) => `0x${i}`) {
  return Array.from({ length: count }, (_, i) => ({
    exchangeTraderId: idOf(i),
    rank: i + 1,
    headlineRoi: 1,
    headlinePnl: 2,
    headlineWinRate: null,
    raw: { i },
  }))
}

/** Row count of the JSON array a bulk statement received. */
function jsonRows(params: unknown[] | undefined): Array<{ exchange_trader_id: string }> {
  const json = (params ?? []).find(
    (value): value is string => typeof value === 'string' && value.startsWith('[')
  )
  return json ? (JSON.parse(json) as Array<{ exchange_trader_id: string }>) : []
}

function callsOf(fragment: string) {
  return clientQuery.mock.calls.filter(([sql]) => String(sql).includes(fragment))
}

describe('snapshot publication writes a board in bounded statements (#687)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    baselineQuery.mockResolvedValue({ rows: [] })
    let nextId = 1
    const ids = new Map<string, number>()
    clientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO arena.leaderboard_snapshots')) {
        return { rows: [{ id: 90, scraped_at: '2026-11-30 16:00:00.000000+00' }], rowCount: 1 }
      }
      const rows = jsonRows(params)
      if (sql.includes('INSERT INTO arena.traders')) {
        return {
          rows: rows.map((r) => {
            if (!ids.has(r.exchange_trader_id)) ids.set(r.exchange_trader_id, nextId++)
            return { id: ids.get(r.exchange_trader_id), exchange_trader_id: r.exchange_trader_id }
          }),
          rowCount: rows.length,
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

  it('splits rows into fixed chunks', () => {
    expect(publishRowChunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(publishRowChunks([], 2)).toEqual([])
    expect(() => publishRowChunks([1], 0)).toThrow(/bad chunk size/)
    expect(PUBLISH_ROW_CHUNK).toBe(5_000)
  })

  it('writes traders, entries and headline stats of a 12,001-row board in 5,000-row statements', async () => {
    const rows = boardRows(12_001)

    const result = await publishLeaderboardSnapshotInTransaction(
      { query: clientQuery } as unknown as IngestQueryExecutor,
      {
        src,
        timeframe: 7,
        rows: rows as never,
        rejects: [],
        rawObjectId: 1,
        expectedCountOverride: 12_001,
      },
      jest.fn(async () => undefined)
    )

    expect(result.published).toBe(true)
    for (const fragment of [
      'INSERT INTO arena.traders',
      'INSERT INTO arena.leaderboard_entries',
      'INSERT INTO arena.trader_stats',
    ]) {
      const sizes = callsOf(fragment).map(([, params]) => jsonRows(params as unknown[]).length)
      expect({ fragment, sizes }).toEqual({ fragment, sizes: [5_000, 5_000, 2_001] })
    }
    // Every chunk kept its order: the entries' trader ids cover the board exactly once.
    const entryIds = callsOf('INSERT INTO arena.leaderboard_entries').flatMap(([, params]) =>
      jsonRows(params as unknown[]).map((r) => r.exchange_trader_id)
    )
    expect(entryIds).toEqual(rows.map((r) => r.exchangeTraderId))
  })

  it('still refuses a board whose trader ids repeat across chunks, before any entry is written', async () => {
    // Row 5,000 repeats row 0: one statement used to reject it; chunked, the
    // id map comes back one short and the publication fails closed.
    const rows = boardRows(5_001, (i) => (i === 5_000 ? '0x0' : `0x${i}`))

    await expect(
      publishLeaderboardSnapshotInTransaction(
        { query: clientQuery } as unknown as IngestQueryExecutor,
        {
          src,
          timeframe: 7,
          rows: rows as never,
          rejects: [],
          rawObjectId: 1,
          expectedCountOverride: 5_001,
        },
        jest.fn(async () => undefined)
      )
    ).rejects.toThrow('trader upsert count mismatch')
    expect(callsOf('INSERT INTO arena.leaderboard_entries')).toHaveLength(0)
    expect(callsOf('INSERT INTO arena.trader_stats')).toHaveLength(0)
  })

  it('fails closed when a chunk writes fewer entries than it was given', async () => {
    const base = clientQuery.getMockImplementation()!
    clientQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO arena.leaderboard_entries')) {
        const rows = jsonRows(params)
        return { rows: [], rowCount: rows.length - 1 }
      }
      return base(sql, params)
    })

    await expect(
      publishLeaderboardSnapshotInTransaction(
        { query: clientQuery } as unknown as IngestQueryExecutor,
        {
          src,
          timeframe: 7,
          rows: boardRows(6_000) as never,
          rejects: [],
          rawObjectId: 1,
          expectedCountOverride: 6_000,
        },
        jest.fn(async () => undefined)
      )
    ).rejects.toThrow('leaderboard entry insert count mismatch: expected=6000, actual=4999')
  })
})
