/**
 * The watchlist stores and returns the public source name, and recognises a
 * star written under the registry slug (the name the trader page sends).
 */

type Row = { user_id: string; source: string; source_trader_id: string; handle: string | null }

jest.mock('next/server', () => {
  class MockNextResponse {
    status: number
    constructor(
      private readonly body: unknown,
      init: { status?: number } = {}
    ) {
      this.status = init.status ?? 200
    }
    async json() {
      return this.body
    }
    static json(body: unknown, init?: { status?: number }) {
      return new MockNextResponse(body, init)
    }
  }
  return { NextResponse: MockNextResponse }
})

jest.mock('@/lib/api/middleware', () => ({
  withAuth: (handler: (ctx: unknown) => unknown) => handler,
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))

jest.mock('@/lib/sources/public-source-name', () => ({
  resolveSourceNameForms: jest.fn(async (_supabase: unknown, source: string) =>
    source === 'gate_futures' || source === 'gateio'
      ? { publicName: 'gateio', forms: ['gateio', 'gate_futures'] }
      : { publicName: source, forms: [source] }
  ),
}))

import { DELETE, GET, POST } from '../route'

const USER = { id: 'user-1' }

/** In-memory `trader_watchlist`; the published ranking view answers `ranked`. */
function database(rows: Row[], ranked: Array<Record<string, unknown>> = []) {
  const table = () => {
    let mode: 'select' | 'delete' = 'select'
    const filters: Array<(row: Row) => boolean> = []
    const matching = () => rows.filter((row) => filters.every((f) => f(row)))
    const chain: Record<string, unknown> = {
      select: () => chain,
      order: () => chain,
      limit: () => chain,
      delete: () => {
        mode = 'delete'
        return chain
      },
      eq: (field: keyof Row, value: unknown) => {
        filters.push((row) => row[field] === value)
        return chain
      },
      in: (field: keyof Row, values: unknown[]) => {
        filters.push((row) => values.includes(row[field]))
        return chain
      },
      upsert: async (row: Row) => {
        const index = rows.findIndex(
          (r) =>
            r.user_id === row.user_id &&
            r.source === row.source &&
            r.source_trader_id === row.source_trader_id
        )
        if (index >= 0) rows[index] = row
        else rows.push(row)
        return { error: null }
      },
      then: (resolve: (value: unknown) => void) => {
        const hit = matching()
        if (mode === 'delete') {
          for (const row of hit) rows.splice(rows.indexOf(row), 1)
          resolve({ data: null, error: null })
          return
        }
        resolve({ data: hit, error: null, count: hit.length })
      },
    }
    return chain
  }
  const rankingView = () => {
    const chain: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'in', 'not', 'limit']) chain[method] = () => chain
    chain.then = (resolve: (value: unknown) => void) => resolve({ data: ranked, error: null })
    return chain
  }
  return {
    from: (name: string) => (name === 'trader_watchlist' ? table() : rankingView()),
  }
}

function request(body: unknown) {
  return { json: async () => body }
}

async function watchlistOf(response: unknown): Promise<Array<Record<string, unknown>>> {
  const body = await (response as { json: () => Promise<unknown> }).json()
  return (body as { watchlist: Array<Record<string, unknown>> }).watchlist
}

describe('watchlist source names', () => {
  it('stores a star sent with the registry slug under the public name', async () => {
    const rows: Row[] = []
    const res = await (POST as (ctx: unknown) => Promise<unknown>)({
      user: USER,
      supabase: database(rows),
      request: request({ source: 'gate_futures', source_trader_id: 't1', handle: 'Alice' }),
    })

    expect(rows).toEqual([
      { user_id: 'user-1', source: 'gateio', source_trader_id: 't1', handle: 'Alice' },
    ])
    expect(await watchlistOf(res)).toEqual([
      expect.objectContaining({ source: 'gateio', source_names: ['gateio', 'gate_futures'] }),
    ])
  })

  it('lists a star stored under the registry slug as the public name, once', async () => {
    const rows: Row[] = [
      { user_id: 'user-1', source: 'gate_futures', source_trader_id: 't1', handle: null },
      { user_id: 'user-1', source: 'gateio', source_trader_id: 't1', handle: null },
      { user_id: 'user-1', source: 'bybit', source_trader_id: 't2', handle: null },
    ]
    const res = await (GET as (ctx: unknown) => Promise<unknown>)({
      user: USER,
      supabase: database(rows),
    })

    expect((await watchlistOf(res)).map((item) => [item.source, item.source_trader_id])).toEqual([
      ['gateio', 't1'],
      ['bybit', 't2'],
    ])
  })

  it('removes the star whichever spelling it was stored under', async () => {
    const rows: Row[] = [
      { user_id: 'user-1', source: 'gate_futures', source_trader_id: 't1', handle: null },
      { user_id: 'user-1', source: 'gateio', source_trader_id: 't1', handle: null },
      { user_id: 'user-1', source: 'gateio', source_trader_id: 't9', handle: null },
    ]
    await (DELETE as (ctx: unknown) => Promise<unknown>)({
      user: USER,
      supabase: database(rows),
      request: request({ source: 'gateio', source_trader_id: 't1' }),
    })

    expect(rows).toEqual([
      { user_id: 'user-1', source: 'gateio', source_trader_id: 't9', handle: null },
    ])
  })

  it('returns published ranking fields from writes too, as GET does', async () => {
    // The client caches a write's response as the whole list; without these
    // fields the watchlist page's rank / ROI columns go blank after a change.
    const ranked = [
      {
        source: 'bybit',
        source_trader_id: 't2',
        roi: 10,
        pnl: 100,
        rank: 1,
        arena_score: 80,
        win_rate: 60,
        avatar_url: null,
        max_drawdown: 5,
        score_completeness: 'full',
        metrics_estimated: false,
        is_outlier: false,
        computed_at: new Date().toISOString(),
        season_id: '90D',
      },
    ]
    const rows: Row[] = [
      { user_id: 'user-1', source: 'bybit', source_trader_id: 't1', handle: null },
      { user_id: 'user-1', source: 'bybit', source_trader_id: 't2', handle: null },
    ]
    const supabase = database(rows, ranked)

    const listed = await watchlistOf(
      await (GET as (ctx: unknown) => Promise<unknown>)({ user: USER, supabase })
    )
    const afterDelete = await watchlistOf(
      await (DELETE as (ctx: unknown) => Promise<unknown>)({
        user: USER,
        supabase,
        request: request({ source: 'bybit', source_trader_id: 't1' }),
      })
    )

    const t2Listed = listed.find((item) => item.source_trader_id === 't2')
    expect(t2Listed).toEqual(expect.objectContaining({ rank: 1, roi: 10 }))
    expect(afterDelete).toEqual([t2Listed])
  })
})
