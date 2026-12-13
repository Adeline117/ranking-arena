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

import { GET } from '../route'

type Result = { data: unknown; error: unknown }

function queryResult(result: Result) {
  const query = {
    select: jest.fn(() => query),
    eq: jest.fn(() => query),
    is: jest.fn(() => query),
    not: jest.fn(() => query),
    limit: jest.fn(() => query),
    then: (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  }
  return query
}

function mockTables(tables: Record<string, Result>) {
  const queries: Record<string, ReturnType<typeof queryResult>> = {}
  mockFrom.mockImplementation((table: string) => {
    queries[table] = queryResult(tables[table])
    return queries[table]
  })
  return queries
}

async function call() {
  const response = (await (GET as unknown as (request: unknown) => Promise<unknown>)({})) as {
    status: number
    json: () => Promise<Record<string, unknown>>
  }
  return { status: response.status, body: await response.json() }
}

describe('GET /api/messages/unread-count', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('asks only for unread, non-deleted messages sent to the caller', async () => {
    const queries = mockTables({
      direct_messages: { data: [], error: null },
      conversation_members: { data: [], error: null },
    })

    const { status, body } = await call()

    expect(status).toBe(200)
    expect(body).toEqual({ unread_messages: 0 })
    const messages = queries.direct_messages
    expect(messages.eq).toHaveBeenCalledWith('receiver_id', '11111111-1111-4111-8111-111111111111')
    expect(messages.eq).toHaveBeenCalledWith('read', false)
    expect(messages.is).toHaveBeenCalledWith('deleted_at', null)
  })

  it('leaves out messages from before the conversation was cleared', async () => {
    mockTables({
      direct_messages: {
        data: [
          { conversation_id: 'a', created_at: '2026-12-01T00:00:00Z' },
          { conversation_id: 'a', created_at: '2026-12-06T00:00:00Z' },
          { conversation_id: 'b', created_at: '2026-12-01T00:00:00Z' },
        ],
        error: null,
      },
      conversation_members: {
        data: [{ conversation_id: 'a', cleared_before: '2026-12-05T00:00:00Z' }],
        error: null,
      },
    })

    const { body } = await call()

    expect(body).toEqual({ unread_messages: 2 })
  })

  it.each(['direct_messages', 'conversation_members'])(
    'answers 500, not zero, when the %s read fails',
    async (failing) => {
      const tables: Record<string, Result> = {
        direct_messages: { data: [], error: null },
        conversation_members: { data: [], error: null },
      }
      tables[failing] = { data: null, error: { message: 'boom' } }
      mockTables(tables)

      const { status, body } = await call()

      expect(status).toBe(500)
      expect(body).not.toHaveProperty('unread_messages')
    }
  )
})
