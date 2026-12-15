/**
 * @jest-environment node
 */
import { expireModerationState, type ModerationExpiryDeps } from '../expire-moderation'
import { isBanned } from '../ban-state'

const NOW = new Date('2026-12-15T12:00:00.000Z')
const PAST = '2026-12-15T11:00:00.000Z'
const FUTURE = '2026-12-22T12:00:00.000Z'

type Row = Record<string, unknown>
type Pred = (row: Row) => boolean
type Op =
  | 'user_profiles.select'
  | 'user_profiles.update'
  | 'user_strikes.select'
  | 'group_members.select'
  | 'group_members.update'

/** In-memory Supabase stand-in that really applies the filters it is given. */
function fakeSupabase(tables: Record<string, Row[]>, errors: Partial<Record<Op, string>> = {}) {
  const calls: string[] = []
  const client = {
    from(table: string) {
      const filters: Pred[] = []
      let mode: 'select' | 'update' = 'select'
      let patch: Row = {}
      let limit = Infinity
      let orderCol: string | null = null
      const run = () => {
        calls.push(`${table}.${mode}`)
        const error = errors[`${table}.${mode}` as Op]
        if (error) return { data: null, error: { message: error } }
        let rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)))
        if (orderCol) {
          const col = orderCol
          rows = [...rows].sort((a, b) => String(a[col]).localeCompare(String(b[col])))
        }
        rows = rows.slice(0, limit)
        if (mode === 'update') for (const row of rows) Object.assign(row, patch)
        return { data: rows.map((row) => ({ ...row })), error: null }
      }
      const builder = {
        select() {
          return builder
        },
        update(values: Row) {
          mode = 'update'
          patch = values
          return builder
        },
        not(col: string, op: string, v: null) {
          if (op !== 'is' || v !== null) throw new Error('unsupported not()')
          filters.push((r) => r[col] != null)
          return builder
        },
        lt(col: string, v: string) {
          filters.push((r) => r[col] != null && Date.parse(String(r[col])) < Date.parse(v))
          return builder
        },
        eq(col: string, v: unknown) {
          filters.push((r) => r[col] === v)
          return builder
        },
        in(col: string, vs: unknown[]) {
          filters.push((r) => vs.includes(r[col]))
          return builder
        },
        order(col: string) {
          orderCol = col
          return builder
        },
        limit(n: number) {
          limit = n
          return builder
        },
        then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject)
        },
      }
      return builder
    },
  }
  return { client: client as unknown as ModerationExpiryDeps['supabase'], calls }
}

const log = () => ({ info: jest.fn(), error: jest.fn() })

function profile(id: string, extra: Row = {}): Row {
  return {
    id,
    banned_at: '2026-12-08T12:00:00.000Z',
    banned_reason: 'Auto-escalation (strike #4)',
    banned_by: 'admin-1',
    ban_expires_at: null,
    is_banned: false,
    ...extra,
  }
}

describe('expireModerationState', () => {
  it('lifts only expired temporary bans and leaves active and permanent bans', async () => {
    const tables = {
      user_profiles: [
        profile('expired', { ban_expires_at: PAST }),
        profile('active-temp', { ban_expires_at: FUTURE }),
        profile('permanent'),
        profile('never', { banned_at: null, banned_reason: null, banned_by: null }),
      ],
      group_members: [],
    }
    const { client } = fakeSupabase(tables)

    const result = await expireModerationState({ supabase: client, log: log(), now: () => NOW })

    expect(result).toEqual({ count: 1, unbannedUserIds: ['expired'], mutesCleared: 0 })
    const byId = Object.fromEntries(tables.user_profiles.map((row) => [row.id, row]))
    expect(byId.expired).toMatchObject({
      banned_at: null,
      banned_reason: null,
      banned_by: null,
      ban_expires_at: null,
      is_banned: false,
    })
    expect(byId['active-temp']).toMatchObject({ ban_expires_at: FUTURE })
    expect(byId['active-temp'].banned_at).not.toBeNull()
    expect(byId.permanent.banned_at).not.toBeNull()
    // Only the lifted row reads as not banned.
    for (const row of tables.user_profiles) {
      const stored = row as Parameters<typeof isBanned>[0]
      expect(isBanned(stored, NOW)).toBe(row.id !== 'expired' && row.id !== 'never')
    }
  })

  it('never lifts a temp_ban escalated to perm_ban that kept a stale past ban_expires_at', async () => {
    const tables = {
      user_profiles: [
        // Legacy escalation: the perm-ban writer left the temp ban's expiry.
        profile('escalated', { ban_expires_at: PAST }),
        profile('expired', { ban_expires_at: PAST }),
      ],
      user_strikes: [
        { user_id: 'escalated', strike_type: 'temp_ban', expires_at: PAST },
        { user_id: 'escalated', strike_type: 'perm_ban', expires_at: null },
        { user_id: 'expired', strike_type: 'temp_ban', expires_at: PAST },
      ],
      group_members: [],
    }
    const { client, calls } = fakeSupabase(tables)

    const result = await expireModerationState({ supabase: client, log: log(), now: () => NOW })

    expect(result.unbannedUserIds).toEqual(['expired'])
    const escalated = tables.user_profiles.find((row) => row.id === 'escalated')
    expect(escalated).toMatchObject({ banned_at: '2026-12-08T12:00:00.000Z', ban_expires_at: PAST })
    expect(isBanned(escalated as Parameters<typeof isBanned>[0], NOW)).toBe(true)
    expect(calls).toEqual([
      'user_profiles.select',
      'user_strikes.select',
      'user_profiles.update',
      'group_members.select',
    ])
    // user_strikes is history: untouched.
    expect(tables.user_strikes).toHaveLength(3)
  })

  it('makes no profile write when every expired candidate is perm-banned, and reports a full batch of them', async () => {
    const tables = {
      user_profiles: [
        profile('p1', { ban_expires_at: '2026-12-01T00:00:00.000Z' }),
        profile('p2', { ban_expires_at: '2026-12-02T00:00:00.000Z' }),
        profile('expired', { ban_expires_at: PAST }),
      ],
      user_strikes: [
        { user_id: 'p1', strike_type: 'perm_ban', expires_at: null },
        { user_id: 'p2', strike_type: 'perm_ban', expires_at: null },
      ],
      group_members: [],
    }
    const { client, calls } = fakeSupabase(tables)
    const logger = log()

    const result = await expireModerationState({
      supabase: client,
      log: logger,
      now: () => NOW,
      batchSize: 2,
    })

    expect(result.unbannedUserIds).toEqual([])
    expect(calls).not.toContain('user_profiles.update')
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('permanent bans'))
  })

  it('clears only expired group mutes', async () => {
    const tables = {
      user_profiles: [],
      group_members: [
        { group_id: 'g1', user_id: 'u1', muted_until: PAST, mute_reason: 'spam', muted_by: 'm' },
        { group_id: 'g2', user_id: 'u1', muted_until: FUTURE, mute_reason: 'spam', muted_by: 'm' },
        { group_id: 'g1', user_id: 'u2', muted_until: null, mute_reason: null, muted_by: null },
      ],
    }
    const { client } = fakeSupabase(tables)

    const result = await expireModerationState({ supabase: client, log: log(), now: () => NOW })

    expect(result).toEqual({ count: 1, unbannedUserIds: [], mutesCleared: 1 })
    expect(tables.group_members[0]).toMatchObject({
      muted_until: null,
      mute_reason: null,
      muted_by: null,
    })
    expect(tables.group_members[1]).toMatchObject({ muted_until: FUTURE, mute_reason: 'spam' })
  })

  it('reads at most batchSize candidates per step, oldest expiry first', async () => {
    const tables = {
      user_profiles: [
        profile('b', { ban_expires_at: '2026-12-15T10:00:00.000Z' }),
        profile('a', { ban_expires_at: '2026-12-15T09:00:00.000Z' }),
        profile('c', { ban_expires_at: '2026-12-15T11:00:00.000Z' }),
      ],
      group_members: [],
    }
    const { client } = fakeSupabase(tables)

    const result = await expireModerationState({
      supabase: client,
      log: log(),
      now: () => NOW,
      batchSize: 2,
    })

    expect(result.unbannedUserIds.sort()).toEqual(['a', 'b'])
    expect(tables.user_profiles.find((row) => row.id === 'c')?.banned_at).not.toBeNull()
  })

  it('makes no writes when nothing has expired', async () => {
    const { client, calls } = fakeSupabase({
      user_profiles: [profile('permanent')],
      group_members: [{ group_id: 'g', user_id: 'u', muted_until: FUTURE }],
    })

    const result = await expireModerationState({ supabase: client, log: log(), now: () => NOW })

    expect(result).toEqual({ count: 0, unbannedUserIds: [], mutesCleared: 0 })
    expect(calls).toEqual(['user_profiles.select', 'group_members.select'])
  })

  it('unbans a lapsed temporary ban even when the user has older non-perm strikes', async () => {
    const tables = {
      user_profiles: [profile('expired', { ban_expires_at: PAST })],
      user_strikes: [
        { user_id: 'expired', strike_type: 'warning', expires_at: null },
        { user_id: 'expired', strike_type: 'mute', expires_at: PAST },
        { user_id: 'expired', strike_type: 'temp_ban', expires_at: PAST },
      ],
      group_members: [],
    }
    const { client } = fakeSupabase(tables)

    const result = await expireModerationState({ supabase: client, log: log(), now: () => NOW })

    expect(result.unbannedUserIds).toEqual(['expired'])
  })

  it.each([
    ['user_profiles.select', 'ban candidate read'],
    ['user_strikes.select', 'perm-ban strike read'],
    ['user_profiles.update', 'ban expiry'],
    ['group_members.select', 'mute candidate read'],
    ['group_members.update', 'mute expiry'],
  ] as const)('throws and logs when %s fails', async (op, step) => {
    const { client } = fakeSupabase(
      {
        user_profiles: [profile('expired', { ban_expires_at: PAST })],
        group_members: [{ group_id: 'g', user_id: 'u', muted_until: PAST }],
      },
      { [op]: 'db down' }
    )
    const logger = log()

    await expect(
      expireModerationState({ supabase: client, log: logger, now: () => NOW })
    ).rejects.toThrow(`moderation expiry ${step} failed: db down`)
    expect(logger.error).toHaveBeenCalledWith(`[moderation-expiry] ${step} failed: db down`)
  })
})
