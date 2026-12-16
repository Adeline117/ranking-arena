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

  it('lists only exchanges with published active traders', async () => {
    mockRpc.mockResolvedValue({
      data: [countRow('binance_futures', 1200), countRow('coinex', 0), countRow('bybit', 800)],
      error: null,
    })

    const xml = await staticShard()

    expect(xml).toContain('/exchange/binance-futures</loc>')
    expect(xml).toContain('/exchange/bybit</loc>')
    // Zero active traders, or not published at all: left out.
    expect(xml).not.toContain('/exchange/coinex</loc>')
    expect(xml).not.toContain('/exchange/hyperliquid</loc>')
    // The rest of the static shard is unchanged.
    expect(xml).toContain('/methodology</loc>')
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
