jest.mock('next/server', () => {
  class MockNextResponse {
    _body: unknown
    status: number
    constructor(body: unknown, init: { status?: number } = {}) {
      this._body = body
      this.status = init.status ?? 200
    }
    async json() {
      return this._body
    }
    static json(body: unknown, init?: { status?: number }) {
      return new MockNextResponse(body, init)
    }
  }
  class MockNextRequest {
    url: string
    constructor(url: string) {
      this.url = url
    }
  }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse }
})

type Result = { data: unknown; error: unknown }
const mockLimit = jest.fn<Promise<Result>, [number]>()

function chain(final: Result) {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'in', 'order']) builder[method] = jest.fn(() => builder)
  builder.limit = (n: number) => mockLimit(n)
  builder.then = (resolve: (value: Result) => unknown) => Promise.resolve(final).then(resolve)
  return builder
}

const mockFrom = jest.fn((relation: string) => chain({ data: [], error: null }))

jest.mock('@/lib/api/with-admin-auth', () => ({
  withAdminAuth: (handler: Function) => async (request: unknown) =>
    handler({ admin: { id: 'admin' }, supabase: { from: mockFrom }, request }),
}))

jest.mock('@/lib/api/response', () => ({
  success: (data: unknown) => {
    const { NextResponse } = require('next/server')
    return NextResponse.json({ success: true, data })
  },
}))

const mockLogError = jest.fn()
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: (...args: unknown[]) => mockLogError(...args),
  }),
}))

import { NextRequest } from 'next/server'
import { GET } from '../route'

// PostgREST max-rows in production: a larger `.limit()` still returns this many.
const POSTGREST_MAX_ROWS = 1000

function reports(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    content_type: 'post',
    content_id: `p${i}`,
    reporter_id: 'reporter',
    reason: 'spam',
    description: null,
    created_at: '2026-11-01T00:00:00Z',
  }))
}

describe('GET /api/admin/moderation-queue scan cap', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockLimit.mockImplementation(async (n) => ({
      data: reports(Math.min(n, POSTGREST_MAX_ROWS, 1500)),
      error: null,
    }))
  })

  it('flags truncation when the backlog fills one PostgREST response', async () => {
    const response = (await GET(
      new NextRequest('http://localhost/api/admin/moderation-queue') as never
    )) as unknown as { json(): Promise<{ data: { truncated: boolean; total: number } }> }
    const body = await response.json()

    expect(mockLimit.mock.calls[0][0]).toBeLessThanOrEqual(POSTGREST_MAX_ROWS)
    expect(body.data.total).toBe(POSTGREST_MAX_ROWS)
    expect(body.data.truncated).toBe(true)
  })

  it('does not flag a backlog below the cap', async () => {
    mockLimit.mockResolvedValue({ data: reports(3), error: null })
    const response = (await GET(
      new NextRequest('http://localhost/api/admin/moderation-queue') as never
    )) as unknown as { json(): Promise<{ data: { truncated: boolean; total: number } }> }
    const body = await response.json()

    expect(body.data.total).toBe(3)
    expect(body.data.truncated).toBe(false)
  })

  it('logs a failed preview read instead of silently rendering empty content', async () => {
    mockLimit.mockResolvedValue({ data: reports(1), error: null })
    mockFrom.mockImplementation((relation: string) =>
      relation === 'posts'
        ? chain({ data: null, error: { message: 'posts unavailable' } })
        : chain({ data: [], error: null })
    )
    const response = (await GET(
      new NextRequest('http://localhost/api/admin/moderation-queue') as never
    )) as unknown as { json(): Promise<{ data: { total: number } }> }

    expect((await response.json()).data.total).toBe(1)
    expect(mockLogError).toHaveBeenCalledWith('Error fetching reported post previews', {
      error: { message: 'posts unavailable' },
    })
  })
})
