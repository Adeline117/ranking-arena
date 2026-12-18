const mockClientQuery = jest.fn()
const mockClientRelease = jest.fn()
const mockPoolQuery = jest.fn()

jest.mock('@/lib/ingest/db', () => ({
  getIngestPool: jest.fn(() => ({ query: mockPoolQuery })),
  ingestClientConnect: jest.fn(async () => ({
    query: mockClientQuery,
    release: mockClientRelease,
  })),
}))

import type { SourceRow } from '../../core/types'
import { markPositionsDeclined, POSITIONS_DECLINED_META_KEY, publishPositions } from '../publish'

const source = { slug: 'toobit_futures', currency: 'USDT' } as SourceRow

describe('positions not-public marker (#843)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockClientQuery.mockResolvedValue({ rows: [], rowCount: 0 })
    mockPoolQuery.mockResolvedValue({ rows: [], rowCount: 1 })
  })

  it('records the marker on the trader without touching the stored positions', async () => {
    await markPositionsDeclined(7)

    expect(mockPoolQuery).toHaveBeenCalledTimes(1)
    const [sql, params] = mockPoolQuery.mock.calls[0]
    expect(String(sql)).toContain('UPDATE arena.traders')
    expect(String(sql)).toContain('meta = meta || jsonb_build_object($2::text, now())')
    expect(String(sql)).not.toContain('positions_current')
    expect(params).toEqual([7, POSITIONS_DECLINED_META_KEY])
    expect(POSITIONS_DECLINED_META_KEY).toBe('positions_declined_at')
    expect(mockClientQuery).not.toHaveBeenCalled()
  })

  it('a successful publish clears the marker inside the snapshot transaction', async () => {
    await publishPositions(source, 7, [], '2026-12-17T00:00:00.000Z')

    const statements = mockClientQuery.mock.calls.map(([sql]) => String(sql))
    expect(statements[0]).toBe('BEGIN')
    expect(statements[1]).toContain('DELETE FROM arena.positions_current')
    expect(statements[2]).toContain('UPDATE arena.traders SET meta = meta - $2::text')
    expect(mockClientQuery.mock.calls[2][1]).toEqual([7, POSITIONS_DECLINED_META_KEY])
    expect(statements.at(-1)).toBe('COMMIT')
  })

  it('a failed publish rolls the marker clear back with the snapshot', async () => {
    mockClientQuery.mockImplementation(async (sql: string) => {
      if (String(sql).includes('INSERT INTO arena.positions_current')) throw new Error('boom')
      return { rows: [], rowCount: 0 }
    })
    await expect(
      publishPositions(
        source,
        7,
        [
          {
            symbol: 'BTCUSDT',
            side: 'long',
            leverage: 2,
            size: 1,
            entryPrice: 100,
            markPrice: 110,
            unrealizedPnl: 10,
            raw: {},
          },
        ],
        '2026-12-17T00:00:00.000Z'
      )
    ).rejects.toThrow('boom')

    const statements = mockClientQuery.mock.calls.map(([sql]) => String(sql))
    expect(statements).toContain('ROLLBACK')
    expect(statements).not.toContain('COMMIT')
    expect(mockClientRelease).toHaveBeenCalledTimes(1)
  })
})
