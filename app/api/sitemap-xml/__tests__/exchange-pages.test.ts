const mockCreateClient = jest.fn()
const mockRpc = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => mockCreateClient(...args),
}))

jest.mock('next/server', () => {
  class MockNextResponse {
    readonly body: unknown
    readonly status: number
    readonly headers: Headers
    constructor(body: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
      this.body = body
      this.status = init.status ?? 200
      this.headers = new Headers(init.headers)
    }
    async text() {
      return typeof this.body === 'string' ? this.body : JSON.stringify(this.body)
    }
  }
  return { NextResponse: MockNextResponse }
})

import { GET } from '../route'

function request(path: string) {
  return { nextUrl: new URL(path) } as never
}

function countRow(source: string, active: number) {
  return { source, published_rank_count: active, idle_rank_count: 0, active_rank_count: active }
}

async function staticShard(): Promise<string> {
  const response = await GET(request('http://localhost/api/sitemap-xml?shard=0'))
  return response.text()
}

// #1388: an exchange page whose board is confirmed empty is noindex, so the
// sitemap must not list it either; a failed read lists them all.
describe('sitemap exchange landing pages', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCreateClient.mockReturnValue({ rpc: mockRpc })
  })

  function countsBySeason(bySeason: Record<string, Array<ReturnType<typeof countRow>>>) {
    mockRpc.mockImplementation(async (_fn: string, args: { p_season_id: string }) => ({
      data: bySeason[args.p_season_id] ?? [],
      error: null,
    }))
  }

  it('lists only exchanges with published active traders', async () => {
    const all = [countRow('binance_futures', 1200), countRow('coinex', 0), countRow('bybit', 800)]
    countsBySeason({ '90D': all, '30D': all, '7D': all })

    const xml = await staticShard()

    expect(xml).toContain('/exchange/binance-futures</loc>')
    expect(xml).toContain('/exchange/bybit</loc>')
    // Zero active traders, or not published at all: left out.
    expect(xml).not.toContain('/exchange/coinex</loc>')
    expect(xml).not.toContain('/exchange/hyperliquid</loc>')
    // The rest of the static shard is unchanged.
    expect(xml).toContain('/methodology</loc>')
  })

  it('lists an exchange that only has a 30D or 7D board (kucoin, lbank)', async () => {
    countsBySeason({
      '90D': [countRow('binance_futures', 1200), countRow('mexc', 0), countRow('gateio', 0)],
      '30D': [countRow('binance_futures', 1100), countRow('mexc', 40), countRow('gateio', 0)],
      '7D': [countRow('binance_futures', 900), countRow('mexc', 0), countRow('gateio', 15)],
    })

    const xml = await staticShard()

    expect(xml).toContain('/exchange/binance-futures</loc>')
    expect(xml).toContain('/exchange/mexc</loc>')
    expect(xml).toContain('/exchange/gateio</loc>')
    expect(xml).not.toContain('/exchange/coinex</loc>')
  })

  it('lists every exchange when one of the three window reads fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockRpc.mockImplementation(async (_fn: string, args: { p_season_id: string }) =>
      args.p_season_id === '7D'
        ? { data: null, error: { message: 'timeout' } }
        : { data: [countRow('binance_futures', 1200)], error: null }
    )

    try {
      const xml = await staticShard()
      expect(xml).toContain('/exchange/coinex</loc>')
      expect(xml).toContain('/exchange/hyperliquid</loc>')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('lists every exchange when the counts read fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockRpc.mockResolvedValue({ data: null, error: { message: 'timeout' } })

    try {
      const xml = await staticShard()
      expect(xml).toContain('/exchange/coinex</loc>')
      expect(xml).toContain('/exchange/hyperliquid</loc>')
      expect(xml).toContain('/exchange/binance-futures</loc>')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('lists every exchange when the counts read stalls past its deadline', async () => {
    jest.useFakeTimers()
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockRpc.mockReturnValue(new Promise(() => {}))

    try {
      const pending = staticShard()
      await jest.advanceTimersByTimeAsync(3_000)
      const xml = await pending
      expect(xml).toContain('/exchange/coinex</loc>')
      expect(xml).toContain('/exchange/binance-futures</loc>')
    } finally {
      consoleError.mockRestore()
      jest.useRealTimers()
    }
  })

  it('lists every exchange when the read throws', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation()
    mockRpc.mockRejectedValue(new Error('network down'))

    try {
      const xml = await staticShard()
      expect(xml).toContain('/exchange/coinex</loc>')
      expect(xml).toContain('/exchange/binance-futures</loc>')
    } finally {
      consoleError.mockRestore()
    }
  })
})
