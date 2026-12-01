import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import {
  purgeStaleRankSources,
  staleRankPurgeLine,
  STALE_RANK_PURGE_CONTRACT,
} from '../purge-stale-rank-sources'

const COHORT = '00000000-0000-4000-8000-000000000001'

function executor(options: { installed: boolean; purge: () => unknown }) {
  const statements: string[] = []
  const tx: RankPublicationSqlExecutor = {
    async query(text) {
      statements.push(text.replace(/\s+/g, ' ').trim())
      if (text.includes('to_regprocedure')) {
        return { rows: [{ available: options.installed }] as never[], rowCount: 1 }
      }
      if (text.includes('purge_stale_leaderboard_rank_sources(')) {
        return { rows: [{ result: options.purge() }] as never[], rowCount: 1 }
      }
      return { rows: [], rowCount: null }
    },
  }
  return { tx, statements }
}

const ok = (deleted: number, remaining: number) => ({
  contract: STALE_RANK_PURGE_CONTRACT,
  season_id: '90D',
  score_cohort_id: COHORT,
  retention_days: 7,
  batch_limit: 5000,
  deleted_count: deleted,
  remaining_count: remaining,
})

describe('purgeStaleRankSources', () => {
  it('skips without any savepoint when the migration is not installed', async () => {
    const { tx, statements } = executor({ installed: false, purge: () => ok(1, 0) })
    await expect(purgeStaleRankSources(tx, '90D', COHORT)).resolves.toEqual({
      status: 'not_installed',
    })
    expect(statements).toHaveLength(1)
  })

  it('runs under a savepoint and releases it after a valid result', async () => {
    const { tx, statements } = executor({ installed: true, purge: () => ok(12, 3) })
    await expect(purgeStaleRankSources(tx, '90D', COHORT)).resolves.toEqual({
      status: 'purged',
      deletedCount: 12,
      remainingCount: 3,
    })
    expect(statements.filter((s) => /SAVEPOINT/.test(s))).toEqual([
      'SAVEPOINT arena_stale_rank_purge',
      'RELEASE SAVEPOINT arena_stale_rank_purge',
    ])
  })

  it('rolls back only the purge when the function fails, and never throws', async () => {
    const { tx, statements } = executor({
      installed: true,
      purge: () => {
        throw new Error('canceling statement due to lock timeout')
      },
    })
    await expect(purgeStaleRankSources(tx, '90D', COHORT)).resolves.toEqual({
      status: 'failed',
      error: 'canceling statement due to lock timeout',
    })
    expect(statements.filter((s) => /SAVEPOINT/.test(s))).toEqual([
      'SAVEPOINT arena_stale_rank_purge',
      'ROLLBACK TO SAVEPOINT arena_stale_rank_purge',
      'RELEASE SAVEPOINT arena_stale_rank_purge',
    ])
  })

  it.each([
    ['another contract', { ...ok(1, 0), contract: 'x@1' }],
    ['another season', { ...ok(1, 0), season_id: '7D' }],
    ['another cohort', { ...ok(1, 0), score_cohort_id: '00000000-0000-4000-8000-000000000002' }],
    ['a negative count', ok(-1, 0)],
    ['no result', null],
  ])('rolls the purge back when the result names %s', async (_label, result) => {
    const { tx, statements } = executor({ installed: true, purge: () => result })
    await expect(purgeStaleRankSources(tx, '90D', COHORT)).resolves.toMatchObject({
      status: 'failed',
    })
    expect(statements).toContain('ROLLBACK TO SAVEPOINT arena_stale_rank_purge')
  })

  it('accepts bigint counts serialized as strings', async () => {
    const { tx } = executor({
      installed: true,
      purge: () => ({ ...ok(0, 0), deleted_count: '7', remaining_count: '0' }),
    })
    await expect(purgeStaleRankSources(tx, '90D', COHORT)).resolves.toEqual({
      status: 'purged',
      deletedCount: 7,
      remainingCount: 0,
    })
  })

  it('logs one line per outcome', () => {
    expect(
      staleRankPurgeLine('90D', { status: 'purged', deletedCount: 5, remainingCount: 0 })
    ).toBe('[90D] stale-source purge: purged deleted=5 remaining=0')
    expect(staleRankPurgeLine('7D', { status: 'not_installed' })).toContain('skipped')
    expect(staleRankPurgeLine('30D', { status: 'failed', error: 'boom' })).toContain('FAILED')
  })
})
