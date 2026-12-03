jest.mock('../db', () => ({ getIngestPool: jest.fn() }))

import { getIngestPool } from '../db'
import { getLatestPassedNativeCohort } from '../native-cohort'

const mockQuery = jest.fn()
const mockGetIngestPool = jest.mocked(getIngestPool)

const hyperliquid = {
  id: 20,
  timeframes_native: [7, 30],
  deep_profile_topn: 500,
}

beforeEach(() => {
  mockQuery.mockReset()
  mockGetIngestPool.mockReturnValue({ query: mockQuery } as never)
})

describe('latest PASSED native top-N cohort', () => {
  it('uses Hyperliquid top-500 per native board and de-duplicates the 7d/30d union', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          { snapshot_id: 700, timeframe: 7, scraped_at: '2026-11-25 11:00:00+00' },
          { snapshot_id: 3000, timeframe: 30, scraped_at: '2026-11-25 10:00:00+00' },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            exchange_trader_id: '0x01',
            meta: null,
            timeframe: 7,
            headline_roi: 7.1,
            board_row: { portfolioId: 'p-7' },
          },
          {
            id: 1,
            exchange_trader_id: '0x01',
            meta: null,
            timeframe: 30,
            headline_roi: 30.1,
            board_row: { portfolioId: 'p-30' },
          },
          {
            id: 2,
            exchange_trader_id: '0x02',
            meta: { label: 'second' },
            timeframe: 30,
            headline_roi: 12,
            board_row: null,
          },
        ],
      })

    await expect(
      getLatestPassedNativeCohort(hyperliquid, { includeBoardRows: true })
    ).resolves.toEqual({
      nativeTimeframes: [7, 30],
      foundTimeframes: [7, 30],
      missingTimeframes: [],
      snapshotScrapedAt: { '7': '2026-11-25 11:00:00+00', '30': '2026-11-25 10:00:00+00' },
      snapshotIds: { '7': 700, '30': 3000 },
      traders: [
        {
          id: 1,
          exchange_trader_id: '0x01',
          meta: null,
          headline_rois: { '7': 7.1, '30': 30.1 },
          // Each window keeps its own board row: the account ranked there.
          board_rows: { '7': { portfolioId: 'p-7' }, '30': { portfolioId: 'p-30' } },
        },
        {
          id: 2,
          exchange_trader_id: '0x02',
          meta: { label: 'second' },
          headline_rois: { '30': 12 },
          board_rows: { '30': null },
        },
      ],
    })

    const [snapshotSql, snapshotParams] = mockQuery.mock.calls[0]
    expect(String(snapshotSql)).toContain('timeframe = ANY($2::int[])')
    expect(String(snapshotSql)).toContain('AND count_check_passed')
    expect(String(snapshotSql)).toContain('AND NOT is_derived')
    expect(String(snapshotSql)).toContain('ORDER BY timeframe, scraped_at DESC, id DESC')
    expect(String(snapshotSql)).toContain('AND scraped_at > now() - make_interval(secs => $3::int)')
    expect(snapshotParams).toEqual([hyperliquid.id, [7, 30], 72 * 3600])

    const [membershipSql, membershipParams] = mockQuery.mock.calls[1]
    expect(String(membershipSql)).toContain('e.snapshot_id = ANY($1::bigint[])')
    expect(String(membershipSql)).toContain('e.rank <= $2')
    expect(membershipParams).toEqual([[700, 3000], 500, null, false, null, true])
    expect(membershipParams[0]).not.toContain(9000) // a derived 90d snapshot can never enter
  })

  it('reports every missing declared native timeframe', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ snapshot_id: 700, timeframe: 7 }] })
      .mockResolvedValueOnce({ rows: [] })

    const result = await getLatestPassedNativeCohort({
      ...hyperliquid,
      timeframes_native: [30, 7, 30],
    })

    expect(result.nativeTimeframes).toEqual([7, 30])
    expect(result.foundTimeframes).toEqual([7])
    expect(result.missingTimeframes).toEqual([30])
    expect(result.snapshotIds).toEqual({ '7': 700 })
  })

  it('leaves board rows out unless asked (derived boards do not read them)', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [{ snapshot_id: 700, timeframe: 7, scraped_at: '2026-11-25 11:00:00+00' }],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            exchange_trader_id: '0x01',
            meta: null,
            timeframe: 7,
            headline_roi: 7.1,
            board_row: null,
          },
        ],
      })

    const result = await getLatestPassedNativeCohort({
      id: 19,
      timeframes_native: [7],
      deep_profile_topn: 300,
    })
    expect(result.traders).toEqual([
      { id: 1, exchange_trader_id: '0x01', meta: null, headline_rois: { '7': 7.1 } },
    ])
    expect(mockQuery.mock.calls[1][1][5]).toBe(false)
  })

  it('applies Tier-B claimed and profile-cursor filters after native snapshot selection', async () => {
    const stalerThan = new Date('2026-07-21T12:00:00.000Z')
    mockQuery
      .mockResolvedValueOnce({ rows: [{ snapshot_id: 700, timeframe: 7 }] })
      .mockResolvedValueOnce({ rows: [] })

    await getLatestPassedNativeCohort(
      { id: 19, timeframes_native: [7], deep_profile_topn: 300 },
      {
        excludeClaimed: true,
        profileCursor: { kind: 'tierb_profiled', stalerThan },
      }
    )

    const [membershipSql, membershipParams] = mockQuery.mock.calls[1]
    expect(String(membershipSql)).toContain("(t.meta->>'claimed') IS DISTINCT FROM 'true'")
    expect(String(membershipSql)).toContain('pc.updated_at < $5::timestamptz')
    expect(membershipParams).toEqual([
      [700],
      300,
      'tierb_profiled',
      true,
      stalerThan.toISOString(),
      false,
    ])
  })

  it('returns the profile marker time only when a profile cursor is requested (#894)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ snapshot_id: 700, timeframe: 7 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            exchange_trader_id: 'a',
            meta: null,
            timeframe: 7,
            headline_roi: 1,
            board_row: null,
            profile_cursor_updated_at: '2026-12-01 08:00:00+00',
          },
          {
            id: 2,
            exchange_trader_id: 'b',
            meta: null,
            timeframe: 7,
            headline_roi: 2,
            board_row: null,
            profile_cursor_updated_at: null,
          },
        ],
      })

    const cohort = await getLatestPassedNativeCohort(
      { id: 19, timeframes_native: [7], deep_profile_topn: 300 },
      { profileCursor: { kind: 'tierb_profiled', stalerThan: new Date('2026-12-03T00:00:00Z') } }
    )

    expect(String(mockQuery.mock.calls[1][0])).toContain(
      'CASE WHEN $3::text IS NOT NULL THEN pc.updated_at::text END'
    )
    expect(cohort.traders.map((trader) => trader.profile_cursor_updated_at)).toEqual([
      '2026-12-01 08:00:00+00',
      null,
    ])
  })
})
