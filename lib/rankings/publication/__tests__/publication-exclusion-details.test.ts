import type { RankPublicationSqlExecutor } from '../pg-rpc-client'
import {
  createPublicationExclusionDetailRecorder,
  PublicationExclusionCollector,
  publicationExclusionInsertRow,
  PUBLICATION_EXCLUSION_TRUNCATED_REASON,
  type PublicationExclusionDetail,
  type PublicationExclusionGeneration,
} from '../publication-exclusion-details'

const cohort = '11111111-1111-4111-8111-111111111111'

function detail(index: number, reason = 'outlier'): PublicationExclusionDetail {
  return {
    source: 'bybit',
    sourceTraderId: `trader-${index}`,
    reason,
    rankBoard: 'usd',
    roi: 12000 + index,
    pnl: -5,
    values: { stage: 'scored', is_outlier: true },
  }
}

function generation(
  details: PublicationExclusionDetail[],
  overrides: Partial<PublicationExclusionGeneration> = {}
): PublicationExclusionGeneration {
  return {
    season: '90D',
    scoreCohortId: cohort,
    generationSeq: 42,
    published: true,
    total: details.length,
    details,
    ...overrides,
  }
}

function fakeDatabase(
  options: {
    installed?: boolean
    used?: number
    failInsert?: unknown
    failProbe?: unknown
    failRetention?: unknown
    expired?: number
  } = {}
) {
  const statements: Array<{ text: string; values: unknown[] }> = []
  let transactions = 0
  let rollbacks = 0
  const executor: RankPublicationSqlExecutor = {
    async query(text, values) {
      statements.push({ text, values: [...(values ?? [])] })
      if (text.includes('to_regclass')) {
        if (options.failProbe) throw options.failProbe
        return { rows: [{ available: options.installed !== false }] as never[], rowCount: 1 }
      }
      if (text.includes('AS used')) {
        return { rows: [{ used: options.used ?? 0 }] as never[], rowCount: 1 }
      }
      if (text.startsWith('INSERT INTO arena.rank_publication_exclusions')) {
        if (options.failInsert) throw options.failInsert
        return { rows: [], rowCount: (JSON.parse(String(values?.[0])) as unknown[]).length }
      }
      if (text.startsWith('DELETE FROM arena.rank_publication_exclusions')) {
        if (options.failRetention) throw options.failRetention
        return { rows: [], rowCount: options.expired ?? 0 }
      }
      return { rows: [], rowCount: 0 }
    },
  }
  return {
    statements,
    inserts: () =>
      statements
        .filter((statement) => statement.text.startsWith('INSERT INTO'))
        .map((statement) => ({
          rows: JSON.parse(String(statement.values[0])) as Array<Record<string, unknown>>,
          header: statement.values.slice(1),
        })),
    count: (fragment: string) =>
      statements.filter((statement) => statement.text.includes(fragment)).length,
    transactions: () => transactions,
    rollbacks: () => rollbacks,
    database: {
      async transaction<T>(work: (tx: RankPublicationSqlExecutor) => Promise<T>): Promise<T> {
        transactions += 1
        try {
          return await work(executor)
        } catch (error) {
          rollbacks += 1
          throw error
        }
      },
    },
  }
}

describe('PublicationExclusionCollector', () => {
  it('keeps at most the limit and still counts every excluded row', () => {
    const collector = new PublicationExclusionCollector(2)
    for (let index = 0; index < 5; index += 1) collector.add(detail(index))
    expect(collector.total).toBe(5)
    expect(collector.details.map((row) => row.sourceTraderId)).toEqual(['trader-0', 'trader-1'])
  })
})

describe('publicationExclusionInsertRow', () => {
  it('stores only what the columns accept and keeps a non-finite value as text', () => {
    const row = publicationExclusionInsertRow({
      source: 'bybit',
      sourceTraderId: `a\u0000b${'x'.repeat(400)}`,
      reason: 'roi_out_of_range',
      rankBoard: 'usd',
      roi: Number.POSITIVE_INFINITY,
      pnl: Number.NaN,
      values: { arena_score: Number.NaN, max_drawdown: 12, skipped: undefined, note: null },
    })
    expect(row.source_trader_id).toHaveLength(256)
    expect(row.source_trader_id.startsWith('abx')).toBe(true)
    expect(row.roi).toBeNull()
    expect(row.pnl).toBeNull()
    expect(row.details).toEqual({
      arena_score: 'NaN',
      max_drawdown: 12,
      note: null,
      roi_raw: 'Infinity',
      pnl_raw: 'NaN',
    })
    // The whole batch must survive JSON (what the INSERT receives).
    expect(() => JSON.parse(JSON.stringify([row]))).not.toThrow()
  })

  it('never produces an empty identity the table would refuse', () => {
    const row = publicationExclusionInsertRow({
      ...detail(1),
      source: '',
      sourceTraderId: '\u0000',
    })
    expect(row.source).toBe('(empty)')
    expect(row.source_trader_id).toBe('(empty)')
  })
})

describe('createPublicationExclusionDetailRecorder', () => {
  it('writes every excluded row with its reason code, in batches, under short timeouts', async () => {
    const fake = fakeDatabase()
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l), {
      insertBatch: 2,
    })
    await record(
      generation([
        detail(0, 'outlier'),
        detail(1, 'roi_out_of_range'),
        detail(2, 'filtered_by_scorer'),
      ])
    )

    const inserts = fake.inserts()
    expect(inserts.map((insert) => insert.rows.length)).toEqual([2, 1])
    expect(inserts.flatMap((insert) => insert.rows)).toEqual([
      expect.objectContaining({
        source: 'bybit',
        source_trader_id: 'trader-0',
        reason: 'outlier',
        rank_board: 'usd',
        roi: 12000,
        pnl: -5,
        details: { stage: 'scored', is_outlier: true },
      }),
      expect.objectContaining({ source_trader_id: 'trader-1', reason: 'roi_out_of_range' }),
      expect.objectContaining({ source_trader_id: 'trader-2', reason: 'filtered_by_scorer' }),
    ])
    for (const insert of inserts) expect(insert.header).toEqual(['90D', cohort, 42, true])
    expect(fake.statements[0].text).toBe("SET LOCAL statement_timeout = '10s'")
    expect(fake.statements[1].text).toBe("SET LOCAL lock_timeout = '2s'")
    expect(logs).toEqual([
      `[90D] exclusion details recorded: 3 row(s) of cohort ${cohort} (published=true)`,
    ])
  })

  it('caps the rows of one generation and leaves a truncation marker and a loud log', async () => {
    const fake = fakeDatabase()
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l), {
      maxRowsPerGeneration: 3,
      insertBatch: 2,
    })
    const details = Array.from({ length: 5 }, (_, index) => detail(index))
    // The collector may already have dropped rows: total is what was excluded.
    await record(generation(details, { total: 9 }))

    const rows = fake.inserts().flatMap((insert) => insert.rows)
    expect(rows).toHaveLength(4)
    expect(rows.slice(0, 3).map((row) => row.source_trader_id)).toEqual([
      'trader-0',
      'trader-1',
      'trader-2',
    ])
    expect(rows[3]).toEqual({
      rank_board: null,
      source: '*',
      source_trader_id: '*',
      reason: PUBLICATION_EXCLUSION_TRUNCATED_REASON,
      roi: null,
      pnl: null,
      details: { excluded_total: 9, recorded: 3 },
    })
    expect(logs).toEqual([
      `[90D] EXCLUSION DETAILS TRUNCATED: recorded 3 of 9 excluded row(s) of cohort ${cohort} (limit 3)`,
    ])
  })

  it('writes only what is left of the season 24h budget, and nothing once it is used up', async () => {
    const partly = fakeDatabase({ used: 8 })
    const record = createPublicationExclusionDetailRecorder(partly.database, () => undefined, {
      seasonDailyRowBudget: 10,
    })
    await record(generation(Array.from({ length: 5 }, (_, index) => detail(index))))
    const rows = partly.inserts().flatMap((insert) => insert.rows)
    expect(rows.map((row) => row.reason)).toEqual([
      'outlier',
      'outlier',
      PUBLICATION_EXCLUSION_TRUNCATED_REASON,
    ])

    const full = fakeDatabase({ used: 10 })
    const logs: string[] = []
    await createPublicationExclusionDetailRecorder(full.database, (l) => logs.push(l), {
      seasonDailyRowBudget: 10,
    })(generation([detail(0)]))
    expect(full.inserts()).toEqual([])
    expect(logs[0]).toContain('EXCLUSION DETAILS NOT RECORDED')
    expect(logs[0]).toContain('budget')
  })

  it('never rejects when the write fails: logs loudly and rolls back only its own transaction', async () => {
    const fake = fakeDatabase({ failInsert: new Error('canceling statement due to timeout') })
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l))
    await expect(record(generation([detail(0)]))).resolves.toBeUndefined()
    expect(fake.rollbacks()).toBe(1)
    expect(logs).toEqual([
      '[90D] EXCLUSION DETAILS NOT RECORDED (publication unaffected): canceling statement due to timeout',
    ])
  })

  it('stops and rolls back when the inserts pass the wall-time deadline', async () => {
    const fake = fakeDatabase()
    const logs: string[] = []
    let clock = 0
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l), {
      insertBatch: 1,
      writeDeadlineMs: 100,
      now: () => (clock += 60),
    })
    await expect(record(generation([detail(0), detail(1), detail(2)]))).resolves.toBeUndefined()
    expect(fake.rollbacks()).toBe(1)
    expect(logs[0]).toContain('write passed 100ms')
  })

  it('returns at the overall deadline, skips what is left with one log line, then stays silent', async () => {
    const fake = fakeDatabase()
    let release: () => void = () => undefined
    const stuck = new Promise<void>((resolve) => {
      release = resolve
    })
    let finished: () => void = () => undefined
    const settled = new Promise<void>((resolve) => {
      finished = resolve
    })
    const database = {
      transaction: <T>(work: (tx: RankPublicationSqlExecutor) => Promise<T>) =>
        fake.database
          .transaction((tx) =>
            work({
              query: async (text, values) => {
                if (text.startsWith('INSERT INTO')) await stuck
                return tx.query(text, values)
              },
            })
          )
          .finally(finished),
    }
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(database, (l) => logs.push(l), {
      insertBatch: 1,
      overallDeadlineMs: 20,
    })
    const startedAt = Date.now()
    await expect(record(generation([detail(0), detail(1)]))).resolves.toBeUndefined()
    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('gave up after 20ms')

    // The abandoned write stops at its next step, rolls back and logs nothing;
    // retention never runs.
    release()
    await settled
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.rollbacks()).toBe(1)
    expect(fake.inserts()).toHaveLength(1)
    expect(fake.count('DELETE FROM')).toBe(0)
    expect(logs).toHaveLength(1)
  })

  it('logs to the per-call log when one is passed', async () => {
    const fake = fakeDatabase()
    const defaults: string[] = []
    const perCall: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => defaults.push(l))
    await record(generation([detail(0)]), (l) => perCall.push(l))
    expect(defaults).toEqual([])
    expect(perCall).toHaveLength(1)
  })

  it('skips while the table is not installed, logs it once, and resumes once it exists', async () => {
    const options: Parameters<typeof fakeDatabase>[0] = { installed: false }
    const fake = fakeDatabase(options)
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l))

    await record(generation([detail(0)]))
    await record(generation([detail(1)], { season: '7D' }))
    expect(fake.inserts()).toEqual([])
    expect(fake.count('DELETE FROM')).toBe(0)
    expect(fake.rollbacks()).toBe(0)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('is not installed (20261217235440)')

    // Migration applied later: the next run writes without a worker restart.
    options.installed = true
    await record(generation([detail(2)]))
    expect(fake.inserts()).toHaveLength(1)
  })

  it('treats an undefined-table error (42P01) as "not installed", once', async () => {
    const missing = Object.assign(new Error('relation does not exist'), { code: '42P01' })
    const fake = fakeDatabase({ failInsert: missing })
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l))
    await record(generation([detail(0)]))
    await record(generation([detail(1)]))
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('is not installed')
  })

  it('runs a bounded retention delete in the same job, on its own transaction', async () => {
    const fake = fakeDatabase({ expired: 7 })
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l))
    await record(generation([]))

    expect(fake.inserts()).toEqual([])
    expect(fake.transactions()).toBe(2)
    const retention = fake.statements.find((statement) => statement.text.startsWith('DELETE FROM'))
    expect(retention?.values).toEqual([14, 5000])
    expect(retention?.text).toContain('LIMIT $2::integer')
    expect(logs).toEqual(['[90D] exclusion details retention: deleted 7 row(s) older than 14 days'])
  })

  it('keeps the written details when retention fails', async () => {
    const fake = fakeDatabase({ failRetention: new Error('lock timeout') })
    const logs: string[] = []
    const record = createPublicationExclusionDetailRecorder(fake.database, (l) => logs.push(l))
    await expect(record(generation([detail(0)]))).resolves.toBeUndefined()
    expect(fake.inserts()).toHaveLength(1)
    expect(fake.rollbacks()).toBe(1)
    expect(logs[1]).toContain('retention failed (publication unaffected): lock timeout')
  })
})
