/**
 * #616 step 4: a derived board records its evidence chain through
 * arena.record_derived_leaderboard_evidence in the SAME transaction that
 * writes its snapshot and entries. A refusal rolls the whole board back; only
 * a 42883 naming the RPC (migration not applied yet) is absorbed, behind a
 * savepoint, with a rate-limited error log.
 */
import type { SourceRow } from '../../core/types'

const poolQuery = jest.fn()
const clientQuery = jest.fn()
const release = jest.fn()

jest.mock('../../db', () => ({
  getIngestPool: () => ({ query: poolQuery }),
  ingestClientConnect: jest.fn(async () => ({ query: clientQuery, release })),
}))

import {
  DERIVED_EVIDENCE_RPC_MISSING_LOG_INTERVAL_MS,
  DERIVED_LEADERBOARD_EVIDENCE_CONTRACT,
  DERIVED_LEADERBOARD_EVIDENCE_RPC,
  DerivedLeaderboardEvidenceError,
  derivedLeaderboardEvidenceRpcAvailable,
  isMissingDerivedEvidenceRpcError,
  publishDerivedLeaderboardSnapshot,
  reportDerivedLeaderboardEvidenceRpcMissing,
  resetDerivedLeaderboardEvidenceRpcMissingReporter,
  type DerivedLeaderboardEvidenceInput,
  type PublishDerivedSnapshotInput,
} from '../publish'

const src = {
  id: 34,
  slug: 'okx_futures',
  currency: 'USDT',
  expected_count: null,
  timeframes_native: [90],
  timeframes_derived: [7, 30],
} as unknown as SourceRow

const BOARD_AT = '2026-11-28 12:00:00.123456+00'

function row(exchangeTraderId: string, rank: number, roi: number, pnl: number | null) {
  return {
    exchangeTraderId,
    rank,
    nickname: null,
    avatarUrlOrigin: null,
    walletAddress: null,
    traderKind: 'human' as const,
    botStrategy: null,
    headlineRoi: roi,
    headlinePnl: pnl,
    headlineWinRate: null,
    raw: { derived: true },
  }
}

function evidence(): DerivedLeaderboardEvidenceInput {
  return {
    cohortSnapshotIds: [1001],
    sortMetric: 'roi',
    entries: new Map([
      ['OKX-1', { traderId: 3401, profileAttemptSeq: 11, metrics: ['roi', 'pnl'] }],
      ['OKX-2', { traderId: 3402, profileAttemptSeq: 12, metrics: ['roi'] }],
    ]),
  }
}

function input(overrides: Partial<PublishDerivedSnapshotInput> = {}): PublishDerivedSnapshotInput {
  return {
    src,
    timeframe: 7,
    rows: [row('OKX-1', 1, 50, 1000), row('OKX-2', 2, 20, null)],
    rejects: [],
    expectedCountOverride: 2,
    countBaselineGeneration: 'derived-native-eligibility-v1',
    observationCycleId: 'derive:okx_futures:1',
    scrapedAt: BOARD_AT,
    evidence: evidence(),
    ...overrides,
  }
}

type RpcBehaviour = 'ok' | Error

function arrange(rpc: RpcBehaviour = 'ok'): void {
  clientQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO arena.leaderboard_snapshots')) {
      return { rows: [{ id: 2001, scraped_at: BOARD_AT }], rowCount: 1 }
    }
    if (sql.includes('INSERT INTO arena.traders')) {
      return {
        rows: [
          { id: 3401, exchange_trader_id: 'OKX-1' },
          { id: 3402, exchange_trader_id: 'OKX-2' },
        ],
        rowCount: 2,
      }
    }
    if (sql.includes('INSERT INTO arena.leaderboard_entries')) return { rows: [], rowCount: 2 }
    if (sql.includes('arena.record_derived_leaderboard_evidence')) {
      if (rpc !== 'ok') throw rpc
      return {
        rows: [
          {
            recorded_snapshot_id: 2001,
            recorded_eligible_count: 2,
            recorded_entry_count: 2,
            replayed: false,
          },
        ],
        rowCount: 1,
      }
    }
    return { rows: [], rowCount: 0 }
  })
}

function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function statements(): string[] {
  return clientQuery.mock.calls.map(([sql]) => String(sql).trim())
}

function indexOf(fragment: string): number {
  return statements().findIndex((sql) => sql.includes(fragment))
}

describe('derived board evidence recording', () => {
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()
    resetDerivedLeaderboardEvidenceRpcMissingReporter()
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => consoleError.mockRestore())

  it('records the evidence inside the publish transaction, before COMMIT', async () => {
    arrange()

    const result = await publishDerivedLeaderboardSnapshot(input())

    expect(result.derivedEvidence).toEqual({
      status: 'recorded',
      replayed: false,
      entryCount: 2,
      eligibleCount: 2,
    })
    const order = [
      'BEGIN',
      'INSERT INTO arena.leaderboard_snapshots',
      'INSERT INTO arena.leaderboard_entries',
      'SAVEPOINT derived_leaderboard_evidence',
      'arena.record_derived_leaderboard_evidence',
      'RELEASE SAVEPOINT derived_leaderboard_evidence',
      'COMMIT',
    ].map(indexOf)
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(indexOf('ROLLBACK')).toBe(-1)

    // The producer's board time becomes scraped_at.
    const snapshotParams =
      clientQuery.mock.calls[indexOf('INSERT INTO arena.leaderboard_snapshots')][1]
    expect(snapshotParams[2]).toBe(BOARD_AT)

    const [, rpcParams] =
      clientQuery.mock.calls[indexOf('arena.record_derived_leaderboard_evidence')]
    expect(rpcParams.slice(0, 4)).toEqual([
      2001,
      DERIVED_LEADERBOARD_EVIDENCE_CONTRACT,
      [1001],
      'roi',
    ])
    expect(JSON.parse(rpcParams[4])).toEqual([
      { trader_id: 3401, profile_attempt_seq: 11, metrics: ['pnl', 'roi'] },
      { trader_id: 3402, profile_attempt_seq: 12, metrics: ['roi'] },
    ])
    expect(release).toHaveBeenCalledWith(false)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('rolls the whole derived board back when the RPC refuses it', async () => {
    arrange(pgError('22023', 'profile attempt 11 is older than the 48 h derived max age'))

    const failure = publishDerivedLeaderboardSnapshot(input())
    await expect(failure).rejects.toBeInstanceOf(DerivedLeaderboardEvidenceError)
    await expect(failure).rejects.toThrow(
      'derived evidence for snapshot 2001 refused: profile attempt 11 is older than the 48 h derived max age'
    )

    expect(indexOf('ROLLBACK')).toBeGreaterThan(
      indexOf('arena.record_derived_leaderboard_evidence')
    )
    expect(statements()).not.toContain('ROLLBACK TO SAVEPOINT derived_leaderboard_evidence')
    expect(indexOf('COMMIT')).toBe(-1)
  })

  it('does not treat a 42883 raised by a function the RPC calls as the fallback', async () => {
    arrange(
      pgError('42883', 'function public.rank_publication_trust_evidence(bigint[]) does not exist')
    )

    await expect(publishDerivedLeaderboardSnapshot(input())).rejects.toBeInstanceOf(
      DerivedLeaderboardEvidenceError
    )
    expect(indexOf('COMMIT')).toBe(-1)
    expect(statements()).toContain('ROLLBACK')
  })

  it('keeps the board when the RPC is not deployed, logging at most every 10 minutes', async () => {
    arrange(
      pgError(
        '42883',
        'function arena.record_derived_leaderboard_evidence(bigint, text, bigint[], text, jsonb) does not exist'
      )
    )

    const result = await publishDerivedLeaderboardSnapshot(input())

    expect(result.published).toBe(true)
    expect(result.derivedEvidence).toEqual({ status: 'rpc_missing' })
    const rollbackTo = indexOf('ROLLBACK TO SAVEPOINT derived_leaderboard_evidence')
    expect(rollbackTo).toBeGreaterThan(indexOf('arena.record_derived_leaderboard_evidence'))
    expect(indexOf('COMMIT')).toBeGreaterThan(rollbackTo)
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(consoleError.mock.calls[0][0]).toContain(
      'is not deployed (okx_futures 7d snapshot 2001)'
    )

    await publishDerivedLeaderboardSnapshot(input())
    expect(consoleError).toHaveBeenCalledTimes(1)
  })

  it('rate-limits the missing-RPC report and counts suppressed occurrences', () => {
    reportDerivedLeaderboardEvidenceRpcMissing('a', 0)
    reportDerivedLeaderboardEvidenceRpcMissing('b', 1_000)
    reportDerivedLeaderboardEvidenceRpcMissing(
      'c',
      DERIVED_EVIDENCE_RPC_MISSING_LOG_INTERVAL_MS - 1
    )
    expect(consoleError).toHaveBeenCalledTimes(1)
    reportDerivedLeaderboardEvidenceRpcMissing('d', DERIVED_EVIDENCE_RPC_MISSING_LOG_INTERVAL_MS)
    expect(consoleError).toHaveBeenCalledTimes(2)
    expect(consoleError.mock.calls[0][0]).toContain('occurrences since last report: 1')
    expect(consoleError.mock.calls[1][0]).toContain('occurrences since last report: 3')
  })

  it('refuses an unproven non-NULL headline before any database I/O', async () => {
    const rows = [row('OKX-1', 1, 50, 1000), { ...row('OKX-2', 2, 20, null), headlineWinRate: 60 }]

    await expect(publishDerivedLeaderboardSnapshot(input({ rows }))).rejects.toThrow(
      'evidence [roi] is not its non-NULL headlines [roi,win_rate]'
    )
    expect(clientQuery).not.toHaveBeenCalled()
  })

  it('refuses evidence that does not cover every row before any database I/O', async () => {
    const partial = evidence()
    ;(partial.entries as Map<string, unknown>).delete('OKX-2')

    await expect(publishDerivedLeaderboardSnapshot(input({ evidence: partial }))).rejects.toThrow(
      'derived evidence covers 1 of 2 rows'
    )
    expect(clientQuery).not.toHaveBeenCalled()
  })

  it('records nothing when the count gate fails (no entries were written)', async () => {
    arrange()

    const result = await publishDerivedLeaderboardSnapshot(input({ expectedCountOverride: 300 }))

    expect(result.published).toBe(false)
    expect(result.derivedEvidence).toBeUndefined()
    expect(indexOf('arena.record_derived_leaderboard_evidence')).toBe(-1)
    expect(indexOf('COMMIT')).toBeGreaterThan(0)
  })

  it('publishes without evidence when the producer passes none (legacy mode)', async () => {
    arrange()

    const result = await publishDerivedLeaderboardSnapshot(input({ evidence: null }))

    expect(result.published).toBe(true)
    expect(result.derivedEvidence).toBeUndefined()
    expect(indexOf('SAVEPOINT')).toBe(-1)
  })

  it('probes the RPC through the catalog only', async () => {
    poolQuery.mockResolvedValueOnce({ rows: [{ available: false }] })
    await expect(derivedLeaderboardEvidenceRpcAvailable()).resolves.toBe(false)
    expect(poolQuery).toHaveBeenCalledWith(
      'SELECT pg_catalog.to_regprocedure($1) IS NOT NULL AS available',
      [DERIVED_LEADERBOARD_EVIDENCE_RPC]
    )
    expect(isMissingDerivedEvidenceRpcError(pgError('42883', 'x'))).toBe(false)
  })
})
