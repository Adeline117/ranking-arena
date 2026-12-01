import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import { recordPublicationSourceIdleCounts } from '../publish-season'

function executor(options: { available: boolean; fail?: boolean }) {
  const statements: string[] = []
  const tx: RankPublicationSqlExecutor = {
    async query(text) {
      statements.push(text.trim().split('\n')[0])
      if (text.includes('to_regprocedure')) {
        return { rows: [{ available: options.available }] as never[], rowCount: 1 }
      }
      if (text.includes('arena.record_publication_source_idle_counts($1')) {
        if (options.fail) throw new Error('boom')
        return { rows: [{ sources: 4 }] as never[], rowCount: 1 }
      }
      return { rows: [], rowCount: 0 }
    },
  }
  return { tx, statements }
}

describe('recordPublicationSourceIdleCounts (20261130122719)', () => {
  const cohort = '11111111-1111-4111-8111-111111111111'

  it('does nothing while the recorder is not installed', async () => {
    const { tx, statements } = executor({ available: false })
    await recordPublicationSourceIdleCounts(tx, '90D', cohort, () => undefined)
    expect(statements).toHaveLength(1)
  })

  it('records inside a savepoint and logs the source count', async () => {
    const { tx, statements } = executor({ available: true })
    const logs: string[] = []
    await recordPublicationSourceIdleCounts(tx, '90D', cohort, (line) => logs.push(line))
    expect(statements.slice(1)).toEqual([
      'SAVEPOINT publication_source_idle_counts',
      'SELECT arena.record_publication_source_idle_counts($1, $2::uuid) AS sources',
      'RELEASE SAVEPOINT publication_source_idle_counts',
    ])
    expect(logs).toEqual(['[90D] idle counts recorded for 4 source(s)'])
  })

  it('undoes only its own work on failure and never refuses the season', async () => {
    const { tx, statements } = executor({ available: true, fail: true })
    const logs: string[] = []
    await expect(
      recordPublicationSourceIdleCounts(tx, '90D', cohort, (line) => logs.push(line))
    ).resolves.toBeUndefined()
    expect(statements[statements.length - 1]).toBe(
      'ROLLBACK TO SAVEPOINT publication_source_idle_counts'
    )
    expect(logs[0]).toContain('idle counts not recorded')
  })
})
