import { excludedLifecycles, enabledLifecycleSurfaces } from '../labels'
import { filterByTraderLifecycle } from '@/lib/data/trader-lifecycle'
import {
  crawlLifecycleExclusionSql,
  refreshTraderLifecycle,
  type LifecyclePool,
} from '@/lib/ingest/serving/trader-lifecycle-refresh'

describe('lifecycle filter switch', () => {
  it('is off for every surface by default', () => {
    expect(enabledLifecycleSurfaces({}).size).toBe(0)
    expect(excludedLifecycles('sitemap', {})).toEqual([])
  })

  it('turns on only the named surfaces and never skips T1 or T2', () => {
    // search is not wired to a production path yet, so it is not a surface.
    const env = { TRADER_LIFECYCLE_FILTER: ' Sitemap, crawl ,bogus,search' }
    expect([...enabledLifecycleSurfaces(env)].sort()).toEqual(['crawl', 'sitemap'])
    expect(excludedLifecycles('sitemap', env)).toEqual(['T3', 'T6', 'T7'])
  })
})

describe('filterByTraderLifecycle', () => {
  const items = [
    { source: 'bybit', id: 'a' },
    { source: 'bybit', id: 'b' },
    { source: 'gateio', id: 'c' },
  ]
  const keyOf = (item: (typeof items)[number]) => ({
    source: item.source,
    source_trader_id: item.id,
  })

  it('issues no query and keeps everything when off', async () => {
    const rpc = jest.fn()
    await expect(
      filterByTraderLifecycle({ rpc } as never, 'sitemap', items, keyOf, {})
    ).resolves.toEqual(items)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('drops archive candidates and keeps unlabelled identities when on', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [
        { source: 'bybit', source_trader_id: 'a', lifecycle: 'T6' },
        { source: 'bybit', source_trader_id: 'b', lifecycle: 'T2' },
      ],
      error: null,
    })
    const kept = await filterByTraderLifecycle({ rpc } as never, 'sitemap', items, keyOf, {
      TRADER_LIFECYCLE_FILTER: 'sitemap',
    })
    expect(kept.map((item) => item.id)).toEqual(['b', 'c'])
    expect(rpc).toHaveBeenCalledWith('arena_trader_lifecycle_lookup', {
      p_traders: items.map(keyOf),
    })
  })

  it('fails open when the lookup fails', async () => {
    const rpc = jest.fn().mockResolvedValue({ data: null, error: { message: 'not found' } })
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(
      filterByTraderLifecycle({ rpc } as never, 'sitemap', items, keyOf, {
        TRADER_LIFECYCLE_FILTER: 'sitemap',
      })
    ).resolves.toEqual(items)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

function fakePool(installed: boolean, results: Array<Record<string, unknown>>) {
  const statements: string[] = []
  const client = {
    query: jest.fn(async (text: string) => {
      statements.push(text)
      if (text.includes('refresh_trader_lifecycle_batch($1')) {
        return { rows: [{ result: results.shift() }] }
      }
      return { rows: [] }
    }),
    release: jest.fn(),
  }
  const pool = {
    query: jest.fn(async (text: string) => {
      if (text.includes('to_regprocedure')) return { rows: [{ installed }] }
      if (text.includes('to_regclass')) return { rows: [{ present: installed }] }
      return { rows: [] }
    }),
    connect: jest.fn(async () => client),
  }
  return { pool: pool as unknown as LifecyclePool, client, statements }
}

describe('refreshTraderLifecycle', () => {
  it('does nothing before the migration is applied', async () => {
    const { pool } = fakePool(false, [])
    await expect(refreshTraderLifecycle(pool)).resolves.toEqual({ status: 'not_installed' })
    expect(pool.connect).not.toHaveBeenCalled()
  })

  it('runs batches in short transactions until the pass completes', async () => {
    const { pool, statements } = fakePool(true, [
      { status: 'progress', processed: 2000, changed: 5, cursor: 2000 },
      { status: 'completed', processed: 10, changed: 1, cursor: 0, pass_counts: { T4: 2010 } },
    ])
    await expect(refreshTraderLifecycle(pool)).resolves.toEqual({
      status: 'completed',
      batches: 2,
      processed: 2010,
      changed: 6,
      cursor: 0,
      passCounts: { T4: 2010 },
    })
    expect(statements.filter((s) => s === 'BEGIN')).toHaveLength(2)
    expect(
      statements.filter((s) => s.startsWith('SET LOCAL statement_timeout = 15000'))
    ).toHaveLength(2)
  })

  it('stops at the time budget and leaves the rest to the cursor', async () => {
    const { pool } = fakePool(true, [
      { status: 'progress', processed: 2000, changed: 0, cursor: 2000 },
      { status: 'progress', processed: 2000, changed: 0, cursor: 4000 },
    ])
    let clock = 0
    const report = await refreshTraderLifecycle(pool, {
      budgetMs: 100,
      now: () => (clock += 60),
    })
    expect(report).toMatchObject({ status: 'budget_exhausted', batches: 2, cursor: 4000 })
  })

  it('returns fresh without counting a batch', async () => {
    const { pool } = fakePool(true, [{ status: 'fresh' }])
    await expect(refreshTraderLifecycle(pool)).resolves.toMatchObject({
      status: 'fresh',
      batches: 0,
    })
  })
})

describe('crawlLifecycleExclusionSql', () => {
  it('is empty and query-free when the crawl filter is off', async () => {
    const { pool } = fakePool(true, [])
    await expect(crawlLifecycleExclusionSql(pool, 't', [])).resolves.toBe('')
    expect(pool.query).not.toHaveBeenCalled()
  })

  it('is empty when the label table does not exist yet', async () => {
    const { pool } = fakePool(false, [])
    await expect(crawlLifecycleExclusionSql(pool, 't', ['T6'])).resolves.toBe('')
  })

  it('excludes the labels for the aliased trader when on', async () => {
    const { pool } = fakePool(true, [])
    const sql = await crawlLifecycleExclusionSql(pool, 't', ['T3', 'T6', 'T7'])
    expect(sql).toContain('lifecycle_label.trader_id = t.id')
    expect(sql).toContain("IN ('T3', 'T6', 'T7')")
  })

  it('refuses a non-identifier alias or a non-label value', async () => {
    const { pool } = fakePool(true, [])
    await expect(crawlLifecycleExclusionSql(pool, 't; DROP', ['T6'])).rejects.toThrow()
    await expect(crawlLifecycleExclusionSql(pool, 't', ["T6') OR ('1"])).rejects.toThrow()
  })
})
