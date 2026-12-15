jest.mock('next/server', () => {
  class MockNextResponse {
    _body: unknown
    status: number
    headers: Headers

    constructor(body: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
      this._body = body
      this.status = init.status ?? 200
      this.headers = new Headers(init.headers)
    }

    async json() {
      return this._body
    }

    static json(body: unknown, init?: { status?: number; headers?: HeadersInit }) {
      return new MockNextResponse(body, init)
    }
  }
  return { NextResponse: MockNextResponse }
})

const mockLogError = jest.fn()
const mockFrom = jest.fn()
let mockViewer: { id: string } | null = null
let mockGuard: unknown = null

jest.mock('@/lib/api/middleware', () => ({
  withAuth:
    (handler: (context: { user: { id: string }; request: { url: string } }) => unknown) =>
    async (request: { url: string }) => {
      if (!mockViewer) {
        return {
          status: 401,
          headers: new Headers(),
          json: async () => ({ success: false, error: 'Unauthorized' }),
        }
      }
      return handler({ user: mockViewer, request })
    },
}))
jest.mock('@/lib/features', () => ({ socialFeatureGuard: () => mockGuard }))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: (...args: unknown[]) => mockLogError(...args) }),
}))
jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({ from: (...args: unknown[]) => mockFrom(...args) }),
}))

import { GET } from '../route'

const VIEWER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const GROUP_ID = '10000000-0000-4000-8000-000000000001'
const BANNED_NEW = '20000000-0000-4000-8000-000000000002'
const BANNED_OLD = '30000000-0000-4000-8000-000000000003'
const DB_ERROR = { code: 'XX001', message: 'database failed' }

type Result = { data: unknown; error: unknown }

// One chainable query per table. Every builder method returns the chain, and
// the chain resolves to the configured result whether the route ends it with
// maybeSingle(), limit() or in().
function query(result: Result) {
  const chain: Record<string, jest.Mock> & { then?: unknown } = {}
  for (const method of ['select', 'eq', 'in', 'order', 'limit']) {
    chain[method] = jest.fn(() => chain)
  }
  chain.maybeSingle = jest.fn().mockResolvedValue(result)
  chain.then = (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve)
  return chain
}

function installTables(tables: Record<string, Result>) {
  const queries: Record<string, ReturnType<typeof query>> = {}
  mockFrom.mockImplementation((table: string) => {
    if (!(table in tables)) throw new Error(`Unexpected table ${table}`)
    queries[table] = query(tables[table])
    return queries[table]
  })
  return queries
}

function tablesRead() {
  return mockFrom.mock.calls.map(([table]) => table)
}

const GROUP = { data: { id: GROUP_ID, dissolved_at: null }, error: null }
const BANS = {
  data: [
    { user_id: BANNED_NEW, reason: 'spam', created_at: '2026-12-14T00:00:00+00:00' },
    { user_id: BANNED_OLD, reason: null, created_at: '2026-12-01T00:00:00+00:00' },
  ],
  error: null,
}
const PROFILES = {
  data: [{ id: BANNED_NEW, handle: 'spammer', avatar_url: 'https://cdn.test/a.png' }],
  error: null,
}

function role(value: string | null): Result {
  return { data: value ? { role: value } : null, error: null }
}

function get(groupId = GROUP_ID) {
  return GET({ url: `https://arena.test/api/groups/${groupId}/bans` } as never)
}

describe('GET /api/groups/[id]/bans', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockViewer = { id: VIEWER_ID }
    mockGuard = null
  })

  it('returns 401 without a signed-in viewer and touches no table', async () => {
    mockViewer = null

    const response = await get()

    expect(response.status).toBe(401)
    expect(mockFrom).not.toHaveBeenCalled()
  })

  it('returns the feature guard response before touching any table', async () => {
    mockGuard = { status: 404, guard: true }

    const response = await get()

    expect(response).toBe(mockGuard)
    expect(mockFrom).not.toHaveBeenCalled()
  })

  it('rejects a malformed group id before touching any table', async () => {
    const response = await get('not-a-uuid')

    expect(response.status).toBe(400)
    expect(mockFrom).not.toHaveBeenCalled()
  })

  it('returns 404 for an unknown group', async () => {
    installTables({ groups: { data: null, error: null } })

    const response = await get()

    expect(response.status).toBe(404)
    expect(tablesRead()).toEqual(['groups'])
  })

  it.each([
    ['a plain member', 'member'],
    ['someone who is not in the group', null],
  ])('returns 403 to %s and reads no ban data', async (_label, viewerRole) => {
    installTables({ groups: GROUP, group_members: role(viewerRole) })

    const response = await get()

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Permission denied' })
    expect(tablesRead()).toEqual(['groups', 'group_members'])
  })

  it('checks the role of the authenticated viewer in the requested group', async () => {
    const queries = installTables({ groups: GROUP, group_members: role('member') })

    await get()

    expect(queries.group_members.eq).toHaveBeenCalledWith('group_id', GROUP_ID)
    expect(queries.group_members.eq).toHaveBeenCalledWith('user_id', VIEWER_ID)
  })

  it.each(['owner', 'admin'])(
    'returns the bans with profiles to the group %s',
    async (viewerRole) => {
      const queries = installTables({
        groups: GROUP,
        group_members: role(viewerRole),
        group_bans: BANS,
        user_profiles: PROFILES,
      })

      const response = await get()

      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      expect(await response.json()).toEqual({
        bans: [
          {
            user_id: BANNED_NEW,
            handle: 'spammer',
            avatar_url: 'https://cdn.test/a.png',
            reason: 'spam',
            created_at: '2026-12-14T00:00:00+00:00',
          },
          {
            user_id: BANNED_OLD,
            handle: null,
            avatar_url: null,
            reason: null,
            created_at: '2026-12-01T00:00:00+00:00',
          },
        ],
      })
      expect(queries.group_bans.eq).toHaveBeenCalledWith('group_id', GROUP_ID)
      expect(queries.group_bans.order).toHaveBeenCalledWith('created_at', { ascending: false })
      expect(queries.group_bans.limit).toHaveBeenCalledWith(200)
      expect(queries.user_profiles.in).toHaveBeenCalledWith('id', [BANNED_NEW, BANNED_OLD])
    }
  )

  it('returns an empty list without a profile lookup when nobody is banned', async () => {
    installTables({
      groups: GROUP,
      group_members: role('owner'),
      group_bans: { data: [], error: null },
    })

    const response = await get()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ bans: [] })
    expect(tablesRead()).toEqual(['groups', 'group_members', 'group_bans'])
  })

  it.each([
    ['groups', { groups: { data: null, error: DB_ERROR } }],
    ['group_members', { groups: GROUP, group_members: { data: null, error: DB_ERROR } }],
    [
      'group_bans',
      {
        groups: GROUP,
        group_members: role('owner'),
        group_bans: { data: null, error: DB_ERROR },
      },
    ],
    [
      'user_profiles',
      {
        groups: GROUP,
        group_members: role('owner'),
        group_bans: BANS,
        user_profiles: { data: null, error: DB_ERROR },
      },
    ],
  ])('logs and returns 500 when the %s query fails', async (_table, tables) => {
    installTables(tables)

    const response = await get()

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Failed to load group bans' })
    expect(mockLogError).toHaveBeenCalledTimes(1)
  })
})
