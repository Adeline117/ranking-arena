const mockQuery = jest.fn()

jest.mock('../../db', () => ({
  getIngestPool: () => ({ query: mockQuery }),
  ingestClientConnect: jest.fn(),
}))

import {
  downsampleSnapshotEntries,
  pruneLeaderboardSnapshots,
  SNAPSHOT_ENTRY_DELETE_BATCH,
  snapshotEntryDeleteByKeySql,
  snapshotEntryDownsampleSql,
} from '../series'

describe('pruneLeaderboardSnapshots', () => {
  beforeEach(() => mockQuery.mockReset())

  it('is a no-op marker until the retention migration is installed', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ present: false }] })
    await expect(pruneLeaderboardSnapshots()).resolves.toBe('not_installed')
    expect(mockQuery).toHaveBeenCalledTimes(1)
  })

  it('delegates to the evidence-aware database function with bounded arguments', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ present: true }] })
      .mockResolvedValueOnce({ rows: [{ result: { deleted_snapshots: 3, deleted_entries: 90 } }] })
    await expect(pruneLeaderboardSnapshots(180, 5000)).resolves.toEqual({
      deleted_snapshots: 3,
      deleted_entries: 90,
    })
    expect(String(mockQuery.mock.calls[1][0])).toContain('arena.prune_leaderboard_snapshots(')
    expect(mockQuery.mock.calls[1][1]).toEqual([180, 5000])
  })
})

describe('snapshotEntryDownsampleSql', () => {
  it('pins entries that carry metric-trust observations only when the tables exist', () => {
    expect(snapshotEntryDownsampleSql(true)).toContain('arena.metric_trust_observations')
    expect(snapshotEntryDownsampleSql(false)).not.toContain('metric_trust')
    expect(snapshotEntryDeleteByKeySql(true)).toContain('arena.metric_trust_observations')
    expect(snapshotEntryDeleteByKeySql(false)).not.toContain('metric_trust')
  })

  it('examines only the lookback window just past keepAllDays, so old partitions are pruned', () => {
    for (const present of [true, false]) {
      const sql = snapshotEntryDownsampleSql(present).replace(/\s+/g, ' ')
      expect(sql).toContain("e.scraped_at < now() - ($1 || ' days')::interval")
      expect(sql).toContain(
        "e.scraped_at >= now() - ($1 || ' days')::interval - ($2 || ' days')::interval"
      )
    }
  })

  it('selects keys as text in phase 1 and never deletes there', () => {
    const sql = snapshotEntryDownsampleSql(true).replace(/\s+/g, ' ')
    expect(sql).not.toMatch(/\bDELETE\b/)
    expect(sql).toContain('e.scraped_at::text AS scraped_at')
  })

  it('deletes by full primary key in phase 2', () => {
    const sql = snapshotEntryDeleteByKeySql(true).replace(/\s+/g, ' ')
    expect(sql).toContain('unnest($1::timestamptz[], $2::bigint[], $3::bigint[])')
    expect(sql).toContain('e.scraped_at = doomed.scraped_at')
    expect(sql).toContain('e.snapshot_id = doomed.snapshot_id')
    expect(sql).toContain('e.trader_id = doomed.trader_id')
  })
})

describe('downsampleSnapshotEntries', () => {
  beforeEach(() => mockQuery.mockReset())

  const key = (i: number) => ({
    scraped_at: '2026-11-23 10:00:00.123456+00',
    snapshot_id: String(i),
    trader_id: '7',
  })

  it('examines a 1-day window past the 7-day keep-all horizon by default', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ present: true }] })
      .mockResolvedValueOnce({ rows: [key(1), key(2)], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 })
    await expect(downsampleSnapshotEntries()).resolves.toBe(2)
    expect(mockQuery.mock.calls[1][1]).toEqual([7, 1])
    expect(mockQuery.mock.calls[2][1]).toEqual([
      ['2026-11-23 10:00:00.123456+00', '2026-11-23 10:00:00.123456+00'],
      ['1', '2'],
      ['7', '7'],
    ])
  })

  it('skips phase 2 when nothing is doomed', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ present: true }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
    await expect(downsampleSnapshotEntries()).resolves.toBe(0)
    expect(mockQuery).toHaveBeenCalledTimes(2)
  })

  it('deletes in bounded batches', async () => {
    const doomed = Array.from({ length: SNAPSHOT_ENTRY_DELETE_BATCH + 1 }, (_, i) => key(i))
    mockQuery
      .mockResolvedValueOnce({ rows: [{ present: false }] })
      .mockResolvedValueOnce({ rows: doomed, rowCount: doomed.length })
      .mockResolvedValueOnce({ rows: [], rowCount: SNAPSHOT_ENTRY_DELETE_BATCH })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
    await expect(downsampleSnapshotEntries()).resolves.toBe(SNAPSHOT_ENTRY_DELETE_BATCH + 1)
    expect(mockQuery).toHaveBeenCalledTimes(4)
    expect((mockQuery.mock.calls[2][1] as string[][])[1]).toHaveLength(SNAPSHOT_ENTRY_DELETE_BATCH)
    expect((mockQuery.mock.calls[3][1] as string[][])[1]).toHaveLength(1)
  })
})
