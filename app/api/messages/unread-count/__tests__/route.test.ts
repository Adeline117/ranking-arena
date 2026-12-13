const mockFrom = jest.fn()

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
  withAuth:
    (handler: (context: Record<string, unknown>) => Promise<unknown>) => (request: unknown) =>
      handler({
        user: { id: '11111111-1111-4111-8111-111111111111' },
        supabase: { from: mockFrom },
        request,
      }),
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))

import { ApiError } from '@/lib/api/errors'
import { GET } from '../route'

type Result = { data?: unknown; count?: number | null; error: unknown }

function queryResult(result: Result) {
  const query = {
    select: jest.fn(() => query),
    eq: jest.fn(() => query),
    is: jest.fn(() => query),
    not: jest.fn(() => query),
    in: jest.fn(() => query),
    order: jest.fn(() => query),
    limit: jest.fn(() => query),
    then: (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  }
  return query
}

/**
 * The route reads, in order: the viewer's clear markers, a count over
 * conversations that were never cleared, and (only when markers exist) the
 * unread rows of the cleared conversations.
 */
function mockReads(reads: { markers: Result; unclearedCount: Result; clearedRows?: Result }) {
  const queries = {
    markers: queryResult(reads.markers),
    unclearedCount: queryResult(reads.unclearedCount),
    clearedRows: queryResult(reads.clearedRows ?? { data: [], error: null }),
  }
  let messageReads = 0
  mockFrom.mockImplementation((table: string) => {
    if (table === 'conversation_members') return queries.markers
    messageReads += 1
    return messageReads === 1 ? queries.unclearedCount : queries.clearedRows
  })
  return queries
}

async function call() {
  const response = (await (GET as unknown as (request: unknown) => Promise<unknown>)({})) as {
    json: () => Promise<Record<string, unknown>>
  }
  return response.json()
}

const VIEWER = '11111111-1111-4111-8111-111111111111'

describe('GET /api/messages/unread-count', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('counts unread, non-deleted messages sent to the caller when nothing was cleared', async () => {
    const queries = mockReads({
      markers: { data: [], error: null },
      unclearedCount: { count: 7, error: null },
    })

    expect(await call()).toEqual({ unread_messages: 7 })

    expect(queries.unclearedCount.eq).toHaveBeenCalledWith('receiver_id', VIEWER)
    expect(queries.unclearedCount.eq).toHaveBeenCalledWith('read', false)
    expect(queries.unclearedCount.is).toHaveBeenCalledWith('deleted_at', null)
    expect(queries.unclearedCount.not).not.toHaveBeenCalled()
    expect(queries.clearedRows.select).not.toHaveBeenCalled()
  })

  it('adds only the messages newer than the clear point from cleared conversations', async () => {
    const queries = mockReads({
      markers: {
        data: [{ conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' }],
        error: null,
      },
      unclearedCount: { count: 2, error: null },
      clearedRows: {
        data: [
          { conversation_id: 'a', created_at: '2026-12-06T00:00:00Z' },
          { conversation_id: 'a', created_at: '2026-12-01T00:00:00Z' },
          { conversation_id: 'a', created_at: '2026-11-30T00:00:00Z' },
        ],
        error: null,
      },
    })

    expect(await call()).toEqual({ unread_messages: 3 })

    // Cleared conversations are kept out of the unbounded count and read on
    // their own, newest first, for the same viewer.
    expect(queries.unclearedCount.not).toHaveBeenCalledWith('conversation_id', 'in', '(a)')
    expect(queries.clearedRows.in).toHaveBeenCalledWith('conversation_id', ['a'])
    expect(queries.clearedRows.eq).toHaveBeenCalledWith('receiver_id', VIEWER)
    expect(queries.clearedRows.is).toHaveBeenCalledWith('deleted_at', null)
    expect(queries.clearedRows.order).toHaveBeenCalledWith('created_at', { ascending: false })
  })

  it.each([
    ['clear markers', { markers: { data: null, error: { message: 'boom' } } }],
    ['uncleared count', { unclearedCount: { count: null, error: { message: 'boom' } } }],
    ['uncleared count without a number', { unclearedCount: { count: null, error: null } }],
    ['cleared rows', { clearedRows: { data: null, error: { message: 'boom' } } }],
  ])('fails instead of answering zero when the %s read fails', async (_name, override) => {
    mockReads({
      markers: {
        data: [{ conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' }],
        error: null,
      },
      unclearedCount: { count: 0, error: null },
      clearedRows: { data: [], error: null },
      ...override,
    })

    await expect(call()).rejects.toBeInstanceOf(ApiError)
  })
})
