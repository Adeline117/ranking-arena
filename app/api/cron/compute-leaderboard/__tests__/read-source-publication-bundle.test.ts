/**
 * @jest-environment node
 */

import { mapArenaScoreRowToTraderRow } from '@/lib/rankings/publication/arena-score-row-mapper'
import { encodeColumnarScoreBundle } from '@/lib/rankings/publication/columnar-score-bundle'
import {
  SourcePublicationBundleReaderError,
  readSourcePublicationBundle,
  type SourcePublicationBundleReaderErrorCode,
} from '@/lib/rankings/publication/read-source-publication-bundle'
import {
  DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
  SourcePublicationEvidenceError,
} from '@/lib/rankings/publication/source-publication-evidence'

const NOW = new Date('2026-07-22T00:00:00.000Z')

function scoreRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'alpha',
    market_type: 'futures',
    trader_key: 'trader-1',
    board_rank: 1,
    roi_pct: 12.5,
    pnl_usd: 250,
    win_rate: 60,
    max_drawdown: 8,
    copiers: 4,
    trades_count: 20,
    sharpe_ratio: 1.2,
    sortino_ratio: 1.4,
    calmar_ratio: 1.1,
    volatility_pct: 15,
    trader_kind: null,
    handle: 'Alpha',
    avatar_url: null,
    currency: 'USDT',
    as_of: '2026-07-21T22:30:00.000Z',
    board_as_of: '2026-07-21T23:00:00.000Z',
    ...overrides,
  }
}

function physicalBoard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    registry_slug: 'alpha-futures',
    filter_source: 'alpha',
    window: '30D',
    snapshot_id: 101,
    scraped_at: '2026-07-21T23:00:00.000Z',
    actual_count: 1,
    entry_count: 1,
    rank_limit: 1000,
    rank_limited_entry_count: 1,
    evidence_status: 'passed',
    latest_passed_tie_count: 1,
    latest_attempt_id: 101,
    latest_attempt_scraped_at: '2026-07-21T23:00:00.000Z',
    latest_attempt_passed: true,
    ...overrides,
  }
}

function bundle(
  scoreRows: Record<string, unknown>[] = [scoreRow()],
  physicalBoards: Record<string, unknown>[] = [physicalBoard()]
) {
  // The RPC's columnar form (20261127103322); the reader decodes it back.
  return encodeColumnarScoreBundle({ scoreRows, physicalBoards })
}

function supabaseReturning(data: unknown, error: unknown = null) {
  return {
    rpc: jest.fn().mockResolvedValue({ data, error }),
  }
}

async function captureReaderError(
  operation: Promise<unknown>,
  code: SourcePublicationBundleReaderErrorCode
): Promise<SourcePublicationBundleReaderError> {
  try {
    await operation
  } catch (error) {
    expect(error).toBeInstanceOf(SourcePublicationBundleReaderError)
    expect((error as SourcePublicationBundleReaderError).code).toBe(code)
    return error as SourcePublicationBundleReaderError
  }
  throw new Error(`expected SourcePublicationBundleReaderError(${code})`)
}

describe('readSourcePublicationBundle', () => {
  it('projects only fresh rows and preserves shared aliases plus explicit empty boards', async () => {
    const rawBundle = bundle(
      [
        scoreRow({
          platform: 'shared',
          trader_key: 'shared-trader',
          board_as_of: '2026-07-21T22:00:00.123456Z',
        }),
        scoreRow({
          platform: 'shared',
          trader_key: 'shared-trader-2',
          board_rank: 2,
          board_as_of: '2026-07-21T22:00:00.123456Z',
        }),
        scoreRow({
          platform: 'retained',
          trader_key: 'old-trader',
          board_as_of: '2026-07-19T00:00:00.000Z',
        }),
      ],
      [
        physicalBoard({
          registry_slug: 'shared-z',
          filter_source: 'shared',
          snapshot_id: 202,
          latest_attempt_id: 202,
        }),
        physicalBoard({
          registry_slug: 'shared-a',
          filter_source: 'shared',
          snapshot_id: 201,
          scraped_at: '2026-07-21T22:00:00.123456Z',
          latest_attempt_id: 201,
          latest_attempt_scraped_at: '2026-07-21T22:00:00.123456Z',
        }),
        physicalBoard({
          registry_slug: 'empty-board',
          filter_source: 'empty',
          snapshot_id: 301,
          actual_count: 0,
          entry_count: 0,
          rank_limited_entry_count: 0,
          latest_attempt_id: 301,
        }),
        physicalBoard({
          registry_slug: 'retained-board',
          filter_source: 'retained',
          snapshot_id: 401,
          scraped_at: '2026-07-19T00:00:00.000Z',
          evidence_status: 'stale',
          latest_attempt_id: 401,
          latest_attempt_scraped_at: '2026-07-19T00:00:00.000Z',
        }),
      ]
    )
    const supabase = supabaseReturning(rawBundle)

    const result = await readSourcePublicationBundle(supabase as never, '30D', { now: NOW })

    expect(supabase.rpc).toHaveBeenCalledWith('arena_score_inputs_publish_bundle_columnar_json', {
      p_window: '30D',
      p_per_platform_limit: 1000,
      p_max_age_hours: DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
    })
    expect(result.evidence.scoreRows).toHaveLength(3)
    expect(result.evidence.freshScoreRows.map((row) => row.platform)).toEqual(['shared', 'shared'])
    expect(result.evidence.retainedAliases.map((alias) => alias.source)).toEqual(['retained'])
    expect(result.evidence.freshAliases).toEqual([
      expect.objectContaining({ source: 'empty', explicit_empty: true }),
      expect.objectContaining({
        source: 'shared',
        registry_slugs: ['shared-a', 'shared-z'],
        source_as_of: '2026-07-21T22:00:00.123456Z',
      }),
    ])
    expect(result.freshRowCounts).toEqual(
      new Map([
        ['empty', 0],
        ['shared', 2],
      ])
    )
    expect(result.traderRows).toEqual([
      expect.objectContaining({
        source: 'shared',
        source_trader_id: 'shared-trader',
        roi: 12.5,
        captured_at: '2026-07-21T22:30:00.000Z',
        source_board_as_of: '2026-07-21T22:00:00.123456Z',
      }),
      expect.objectContaining({
        source: 'shared',
        source_trader_id: 'shared-trader-2',
        pnl: 250,
        source_board_as_of: '2026-07-21T22:00:00.123456Z',
      }),
    ])
  })

  it('fails closed on RPC errors and null data before projection', async () => {
    for (const [data, error, code] of [
      [null, { message: 'function unavailable', code: 'PGRST202' }, 'rpc_error'],
      [null, null, 'rpc_null'],
    ] as const) {
      const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)
      await captureReaderError(
        readSourcePublicationBundle(
          supabaseReturning(data, error) as never,
          '30D',
          { now: NOW },
          { mapScoreRow }
        ),
        code
      )
      expect(mapScoreRow).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['top-level array', []],
    ['non-array scoreRows', { scoreRows: {}, physicalBoards: [physicalBoard()] }],
    ['non-array physicalBoards', { scoreRows: [], physicalBoards: {} }],
    [
      'a columnar row shorter than its columns',
      {
        scoreRowColumns: ['platform', 'trader_key'],
        scoreRowValues: [['alpha']],
        physicalBoards: [physicalBoard()],
      },
    ],
    [
      'duplicate columns',
      {
        scoreRowColumns: ['platform', 'platform'],
        scoreRowValues: [],
        physicalBoards: [physicalBoard()],
      },
    ],
    [
      'a column the score row does not have',
      encodeColumnarScoreBundle({
        scoreRows: [scoreRow({ extra: 1 })],
        physicalBoards: [physicalBoard()],
      }),
    ],
    [
      'a missing required column',
      encodeColumnarScoreBundle({
        scoreRows: [
          Object.fromEntries(Object.entries(scoreRow()).filter(([key]) => key !== 'roi_pct')),
        ],
        physicalBoards: [physicalBoard()],
      }),
    ],
  ])('rejects an invalid bundle with %s before projection', async (_label, data) => {
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    await expect(
      readSourcePublicationBundle(
        supabaseReturning(data) as never,
        '30D',
        { now: NOW },
        { mapScoreRow }
      )
    ).rejects.toMatchObject<Partial<SourcePublicationEvidenceError>>({
      code: 'invalid_bundle',
    })
    expect(mapScoreRow).not.toHaveBeenCalled()
  })

  it('splits the elapsed time into the RPC wait and the parsing after it', async () => {
    // A controlled clock: the RPC takes 700 ms, mapping each row 30 ms.
    let clock = 1_000_000
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      const data = bundle(
        [
          scoreRow({ trader_key: 'trader-1', board_rank: 1 }),
          scoreRow({ trader_key: 'trader-2', board_rank: 2 }),
        ],
        [physicalBoard({ actual_count: 2, entry_count: 2, rank_limited_entry_count: 2 })]
      )
      const supabase = {
        rpc: jest.fn().mockImplementation(async () => {
          clock += 700
          return { data, error: null }
        }),
      }
      const mapScoreRow = jest.fn((row: Parameters<typeof mapArenaScoreRowToTraderRow>[0]) => {
        clock += 30
        return mapArenaScoreRowToTraderRow(row)
      })

      const result = await readSourcePublicationBundle(
        supabase as never,
        '30D',
        { now: NOW },
        { mapScoreRow }
      )

      expect(mapScoreRow).toHaveBeenCalledTimes(2)
      expect(result.timings).toEqual({ queryMs: 700, parseMs: 60 })
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('rejects an RPC rank limit that differs from the requested per-alias limit', async () => {
    const supabase = supabaseReturning(bundle())
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    await expect(
      readSourcePublicationBundle(
        supabase as never,
        '30D',
        { now: NOW, perAliasLimit: 925 },
        { mapScoreRow }
      )
    ).rejects.toMatchObject<Partial<SourcePublicationEvidenceError>>({
      code: 'invalid_count',
    })
    expect(supabase.rpc).toHaveBeenCalledWith('arena_score_inputs_publish_bundle_columnar_json', {
      p_window: '30D',
      p_per_platform_limit: 925,
      p_max_age_hours: DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
    })
    expect(mapScoreRow).not.toHaveBeenCalled()
  })

  it('rejects unattested first-party rows before projection', async () => {
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    await expect(
      readSourcePublicationBundle(
        supabaseReturning(bundle([scoreRow({ board_rank: null })])) as never,
        '30D',
        { now: NOW },
        { mapScoreRow }
      )
    ).rejects.toMatchObject<Partial<SourcePublicationEvidenceError>>({
      code: 'unattested_first_party_input',
    })
    expect(mapScoreRow).not.toHaveBeenCalled()
  })

  it('rejects score rows beyond the requested rank limit before projection', async () => {
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    await expect(
      readSourcePublicationBundle(
        supabaseReturning(bundle([scoreRow({ board_rank: 1001 })])) as never,
        '30D',
        { now: NOW, perAliasLimit: 1000 },
        { mapScoreRow }
      )
    ).rejects.toMatchObject<Partial<SourcePublicationEvidenceError>>({
      code: 'rank_limit_exceeded',
    })
    expect(mapScoreRow).not.toHaveBeenCalled()
  })

  it.each([
    ['numeric string', '12.5'],
    ['NaN', Number.NaN],
    ['positive infinity', Number.POSITIVE_INFINITY],
    ['negative infinity', Number.NEGATIVE_INFINITY],
  ])('rejects %s metrics before projection', async (_label, roiPct) => {
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    await expect(
      readSourcePublicationBundle(
        supabaseReturning(
          bundle(
            [scoreRow(), scoreRow({ trader_key: 'invalid-trader', roi_pct: roiPct })],
            [physicalBoard({ actual_count: 2, entry_count: 2 })]
          )
        ) as never,
        '30D',
        { now: NOW },
        { mapScoreRow }
      )
    ).rejects.toMatchObject<Partial<SourcePublicationEvidenceError>>({
      code: 'invalid_bundle',
    })
    expect(mapScoreRow).not.toHaveBeenCalled()
  })

  it('aborts and fails closed when the RPC exceeds its deadline', async () => {
    jest.useFakeTimers()
    let capturedSignal: AbortSignal | undefined
    const abortSignal = jest.fn((signal: AbortSignal) => {
      capturedSignal = signal
      return new Promise<never>(() => {})
    })
    const supabase = { rpc: jest.fn(() => ({ abortSignal })) }
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    try {
      const readPromise = readSourcePublicationBundle(
        supabase as never,
        '30D',
        { now: NOW, timeoutMs: 25 },
        { mapScoreRow }
      )
      const rejection = captureReaderError(readPromise, 'rpc_timeout')

      await jest.advanceTimersByTimeAsync(25)
      await rejection

      expect(abortSignal).toHaveBeenCalledTimes(1)
      expect(capturedSignal?.aborted).toBe(true)
      expect(mapScoreRow).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('enforces the deadline even when the RPC query has no abortSignal method', async () => {
    jest.useFakeTimers()
    const supabase = { rpc: jest.fn(() => new Promise<never>(() => {})) }
    const mapScoreRow = jest.fn(mapArenaScoreRowToTraderRow)

    try {
      const readPromise = readSourcePublicationBundle(
        supabase as never,
        '30D',
        { now: NOW, timeoutMs: 25 },
        { mapScoreRow }
      )
      const rejection = captureReaderError(readPromise, 'rpc_timeout')

      await jest.advanceTimersByTimeAsync(25)
      await rejection

      expect(mapScoreRow).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })
})
