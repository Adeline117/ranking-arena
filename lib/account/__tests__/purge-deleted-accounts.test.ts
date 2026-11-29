/** @jest-environment node */

import {
  countExpiredDeletedAccounts,
  purgeExpiredDeletedAccounts,
  type AccountPurgeDeps,
} from '@/lib/account/purge-deleted-accounts'

const DAY_MS = 24 * 60 * 60 * 1_000
const REQUESTED_AT = Date.parse('2026-10-01T00:00:00.000Z')
/** What POST /api/account/delete stores: request time + 30 days. */
const DEADLINE = REQUESTED_AT + 30 * DAY_MS

type Row = Record<string, unknown>

/**
 * In-memory stand-in for the service-role client. It evaluates the filters the
 * purge sends, so the tests assert which accounts end up erased rather than
 * which calls were made. The RPC mirrors the eligibility branches of
 * public.purge_deleted_account_group_edges (proved against PostgreSQL 17 in
 * supabase/migrations/__tests__/atomic-deleted-account-group-purge.pg17.sh).
 */
class FakeBackend {
  profiles: Row[] = []
  subscriptions: Row[] = []
  authUsers = new Set<string>()
  /** Database clock; defaults to the host clock of the run. */
  dbNow: () => number = () => 0
  failures: {
    list?: string
    rpc?: string
    subscriptions?: string
    authDelete?: string
    profileDelete?: string
  } = {}
  authDeleteCalls: string[] = []

  addPending(id: string, deadline = DEADLINE) {
    this.authUsers.add(id)
    this.profiles.push({
      id,
      deleted_at: new Date(deadline - 30 * DAY_MS).toISOString(),
      deletion_scheduled_at: new Date(deadline).toISOString(),
    })
  }

  addActive(id: string) {
    this.authUsers.add(id)
    this.profiles.push({ id, deleted_at: null, deletion_scheduled_at: null })
  }

  has(id: string) {
    return this.authUsers.has(id) || this.profiles.some((p) => p.id === id)
  }

  private table(name: string): Row[] {
    if (name === 'user_profiles') return this.profiles
    if (name === 'subscriptions') return this.subscriptions
    throw new Error(`unexpected table ${name}`)
  }

  from(name: string) {
    const predicates: Array<(row: Row) => boolean> = []
    let orderBy: string | null = null
    let max = Infinity
    let mode: 'select' | 'delete' = 'select'
    let single = false

    const run = () => {
      const failure =
        name === 'subscriptions'
          ? this.failures.subscriptions
          : mode === 'delete'
            ? this.failures.profileDelete
            : this.failures.list
      if (failure) return { data: null, error: { message: failure } }

      const rows = this.table(name)
      const matched = rows.filter((row) => predicates.every((p) => p(row)))
      if (mode === 'delete') {
        for (const row of matched) rows.splice(rows.indexOf(row), 1)
        return { data: null, error: null }
      }
      if (orderBy) {
        const key = orderBy
        matched.sort((a, b) => String(a[key]).localeCompare(String(b[key])))
      }
      const limited = matched.slice(0, max)
      return { data: single ? (limited[0] ?? null) : limited, error: null }
    }

    const builder = {
      select: () => builder,
      delete: () => {
        mode = 'delete'
        return builder
      },
      eq: (column: string, value: unknown) => {
        predicates.push((row) => row[column] === value)
        return builder
      },
      in: (column: string, values: unknown[]) => {
        predicates.push((row) => values.includes(row[column]))
        return builder
      },
      not: (column: string, operator: string, value: unknown) => {
        if (operator !== 'is' || value !== null) throw new Error('unsupported not()')
        predicates.push((row) => row[column] !== null && row[column] !== undefined)
        return builder
      },
      lt: (column: string, value: string) => {
        predicates.push(
          (row) => typeof row[column] === 'string' && Date.parse(row[column]) < Date.parse(value)
        )
        return builder
      },
      order: (column: string) => {
        orderBy = column
        return builder
      },
      limit: (count: number) => {
        max = count
        return builder
      },
      maybeSingle: () => {
        single = true
        return builder
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    }
    return builder
  }

  async rpc(name: string, args: { p_user_id: string }) {
    if (name !== 'purge_deleted_account_group_edges') throw new Error(`unexpected rpc ${name}`)
    if (this.failures.rpc) return { data: null, error: { message: this.failures.rpc } }
    const profile = this.profiles.find((p) => p.id === args.p_user_id)
    const status = !profile
      ? 'not_found'
      : profile.deleted_at === null
        ? 'account_active'
        : profile.deletion_scheduled_at === null
          ? 'not_scheduled'
          : Date.parse(String(profile.deletion_scheduled_at)) > this.dbNow()
            ? 'grace_period_active'
            : 'purged'
    if (status !== 'purged') return { data: { status }, error: null }
    return {
      data: { status, memberships_removed: 0, bans_removed: 0, owner_memberships_removed: 0 },
      error: null,
    }
  }

  auth = {
    admin: {
      deleteUser: async (id: string) => {
        this.authDeleteCalls.push(id)
        if (this.failures.authDelete) {
          return { error: { message: this.failures.authDelete, status: 500 } }
        }
        if (!this.authUsers.has(id)) return { error: { message: 'User not found', status: 404 } }
        this.authUsers.delete(id)
        // user_profiles.id REFERENCES auth.users(id) ON DELETE CASCADE
        this.profiles = this.profiles.filter((p) => p.id !== id)
        return { error: null }
      },
    },
  }
}

function setup(nowMs: number) {
  const backend = new FakeBackend()
  backend.dbNow = () => nowMs
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const cancelled: string[] = []
  const cancelSubscription = jest.fn(async (id: string) => {
    cancelled.push(id)
    // The customer.subscription.deleted webhook marks the row cancelled.
    for (const row of backend.subscriptions) {
      if (row.stripe_subscription_id === id) row.status = 'canceled'
    }
  })
  const deps = (overrides: Partial<AccountPurgeDeps> = {}): AccountPurgeDeps => ({
    supabase: backend as unknown as AccountPurgeDeps['supabase'],
    cancelSubscription,
    log,
    now: () => new Date(nowMs),
    ...overrides,
  })
  return { backend, log, cancelled, cancelSubscription, deps }
}

describe('purgeExpiredDeletedAccounts', () => {
  it('keeps an account until its 30-day deadline and erases it right after', async () => {
    const before = setup(DEADLINE - 1)
    before.backend.addPending('user-a')
    await expect(purgeExpiredDeletedAccounts(before.deps())).resolves.toMatchObject({
      candidates: 0,
      purged: 0,
    })
    expect(before.backend.has('user-a')).toBe(true)

    const exact = setup(DEADLINE)
    exact.backend.addPending('user-a')
    await purgeExpiredDeletedAccounts(exact.deps())
    expect(exact.backend.has('user-a')).toBe(true)

    const after = setup(DEADLINE + 1)
    after.backend.addPending('user-a')
    await expect(purgeExpiredDeletedAccounts(after.deps())).resolves.toMatchObject({
      candidates: 1,
      purged: 1,
      failed: 0,
    })
    expect(after.backend.has('user-a')).toBe(false)
  })

  it('never touches an active or restored account', async () => {
    const { backend, deps } = setup(DEADLINE + 90 * DAY_MS)
    backend.addActive('user-active')
    // restore_pending_account clears both columns.
    backend.addPending('user-restored')
    Object.assign(backend.profiles[1], { deleted_at: null, deletion_scheduled_at: null })

    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({ candidates: 0 })
    expect(backend.has('user-active')).toBe(true)
    expect(backend.has('user-restored')).toBe(true)
    expect(backend.authDeleteCalls).toEqual([])
  })

  it('lets the database clock veto a host whose clock runs ahead', async () => {
    const { backend, deps, cancelSubscription, log } = setup(DEADLINE + DAY_MS)
    backend.dbNow = () => DEADLINE - DAY_MS
    backend.addPending('user-a')
    backend.subscriptions.push({
      user_id: 'user-a',
      stripe_subscription_id: 'sub_1',
      status: 'active',
      plan: 'yearly',
    })

    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({
      candidates: 1,
      skipped: 1,
      purged: 0,
      failed: 0,
    })
    expect(backend.has('user-a')).toBe(true)
    expect(cancelSubscription).not.toHaveBeenCalled()
    expect(backend.authDeleteCalls).toEqual([])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('grace_period_active'))
  })

  it('is idempotent: a second run finds nothing left to do', async () => {
    const { backend, deps } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.addPending('user-b')

    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({ purged: 2 })
    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toEqual({
      candidates: 0,
      purged: 0,
      skipped: 0,
      deferred: 0,
      failed: 0,
      notAttempted: 0,
      errors: [],
    })
    expect(backend.authDeleteCalls).toEqual(['user-a', 'user-b'])
  })

  it('finishes on the next run when the Auth delete failed half-way', async () => {
    const { backend, deps, log } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.failures.authDelete = 'gotrue unavailable'

    const first = await purgeExpiredDeletedAccounts(deps())
    expect(first).toMatchObject({ purged: 0, failed: 1 })
    expect(first.errors[0]).toContain('Auth delete failed: gotrue unavailable')
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('gotrue unavailable'))
    expect(backend.has('user-a')).toBe(true)

    backend.failures.authDelete = undefined
    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({ purged: 1 })
    expect(backend.has('user-a')).toBe(false)
  })

  it('removes a leftover profile whose Auth user is already gone', async () => {
    const { backend, deps } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.authUsers.delete('user-a')

    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({
      purged: 1,
      failed: 0,
    })
    expect(backend.has('user-a')).toBe(false)
  })

  it('cancels recurring billing before erasing and keeps the account when Stripe fails', async () => {
    const { backend, deps, cancelled } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.subscriptions.push({
      user_id: 'user-a',
      stripe_subscription_id: 'sub_1',
      status: 'past_due',
      plan: 'monthly',
    })

    const failing = jest.fn(async () => {
      throw new Error('stripe down')
    })
    const first = await purgeExpiredDeletedAccounts(deps({ cancelSubscription: failing }))
    expect(first).toMatchObject({ purged: 0, failed: 1 })
    expect(backend.has('user-a')).toBe(true)
    expect(backend.authDeleteCalls).toEqual([])

    await expect(purgeExpiredDeletedAccounts(deps())).resolves.toMatchObject({ purged: 1 })
    expect(cancelled).toEqual(['sub_1'])
    expect(backend.has('user-a')).toBe(false)
  })

  it('without a Stripe canceller defers only accounts that still have recurring billing', async () => {
    const { backend, deps, log } = setup(DEADLINE + 1)
    backend.addPending('user-recurring')
    backend.addPending('user-lifetime')
    backend.addPending('user-ended')
    backend.addPending('user-free')
    backend.subscriptions.push(
      {
        user_id: 'user-recurring',
        stripe_subscription_id: 'sub_1',
        status: 'active',
        plan: 'yearly',
      },
      {
        user_id: 'user-lifetime',
        stripe_subscription_id: 'lifetime_user-lifetime',
        status: 'active',
        plan: 'lifetime',
      },
      {
        user_id: 'user-ended',
        stripe_subscription_id: 'sub_2',
        status: 'canceled',
        plan: 'monthly',
      }
    )

    const report = await purgeExpiredDeletedAccounts(deps({ cancelSubscription: null }))
    expect(report).toMatchObject({ candidates: 4, purged: 3, deferred: 1, failed: 0 })
    expect(report.errors).toEqual([expect.stringContaining('Deferred user-recurring')])
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Deferred user-recurring'))
    expect(backend.has('user-recurring')).toBe(true)
    expect(backend.has('user-lifetime')).toBe(false)
    expect(backend.has('user-ended')).toBe(false)
    expect(backend.has('user-free')).toBe(false)
  })

  it.each([
    ['rpc', 'Group edge purge failed: lock timeout'],
    ['subscriptions', 'Subscription lookup failed: lock timeout'],
  ] as const)('logs a %s database error and leaves the account in place', async (step, message) => {
    const { backend, deps, log } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.failures[step] = 'lock timeout'

    const report = await purgeExpiredDeletedAccounts(deps())
    expect(report).toMatchObject({ purged: 0, failed: 1 })
    expect(report.errors).toEqual([`Failed to delete user-a: ${message}`])
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining(message))
    expect(backend.has('user-a')).toBe(true)
    expect(backend.authDeleteCalls).toEqual([])
  })

  it('logs and throws when the listing query fails', async () => {
    const { backend, deps, log } = setup(DEADLINE + 1)
    backend.addPending('user-a')
    backend.failures.list = 'connection reset'

    await expect(purgeExpiredDeletedAccounts(deps())).rejects.toThrow(
      'Listing expired accounts failed: connection reset'
    )
    expect(log.error).toHaveBeenCalled()
    expect(backend.has('user-a')).toBe(true)
  })

  it('bounds a run by batch size, oldest deadline first', async () => {
    const { backend, deps } = setup(DEADLINE + 10 * DAY_MS)
    backend.addPending('user-newest', DEADLINE + 2 * DAY_MS)
    backend.addPending('user-oldest', DEADLINE)
    backend.addPending('user-middle', DEADLINE + DAY_MS)

    await expect(purgeExpiredDeletedAccounts(deps({ limit: 2 }))).resolves.toMatchObject({
      candidates: 2,
      purged: 2,
    })
    expect(backend.has('user-oldest')).toBe(false)
    expect(backend.has('user-middle')).toBe(false)
    expect(backend.has('user-newest')).toBe(true)
  })

  it('stops starting new accounts once the time budget is spent', async () => {
    const { backend, deps } = setup(DEADLINE + DAY_MS)
    backend.addPending('user-a', DEADLINE)
    backend.addPending('user-b', DEADLINE + 1)
    backend.addPending('user-c', DEADLINE + 2)
    // Clock reads: start, then one per account; each read advances 40 ms.
    let reads = 0
    const now = () => new Date(DEADLINE + DAY_MS + 40 * reads++)

    const report = await purgeExpiredDeletedAccounts(deps({ now, deadlineMs: 100 }))
    expect(report).toMatchObject({ candidates: 3, purged: 2, notAttempted: 1 })
    expect(backend.has('user-c')).toBe(true)
  })
})

describe('countExpiredDeletedAccounts', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }

  function countClient(result: { count: number | null; error: { message: string } | null }) {
    const calls: unknown[][] = []
    const query = {
      select: (...args: unknown[]) => (calls.push(['select', ...args]), query),
      not: (...args: unknown[]) => (calls.push(['not', ...args]), query),
      lt: (...args: unknown[]) => (calls.push(['lt', ...args]), Promise.resolve(result)),
    }
    const supabase = { from: (table: string) => (calls.push(['from', table]), query) }
    return { supabase: supabase as unknown as AccountPurgeDeps['supabase'], calls }
  }

  it('counts accounts past their deadline without reading or changing any row', async () => {
    const { supabase, calls } = countClient({ count: 4, error: null })

    await expect(countExpiredDeletedAccounts(supabase, log, new Date(DEADLINE + 1))).resolves.toBe(
      4
    )

    expect(calls).toEqual([
      ['from', 'user_profiles'],
      ['select', 'id', { count: 'exact', head: true }],
      ['not', 'deleted_at', 'is', null],
      ['lt', 'deletion_scheduled_at', new Date(DEADLINE + 1).toISOString()],
    ])
  })

  it('logs and throws when the count fails', async () => {
    const { supabase } = countClient({ count: null, error: { message: 'boom' } })

    await expect(countExpiredDeletedAccounts(supabase, log)).rejects.toThrow('boom')
    expect(log.error).toHaveBeenCalled()
  })
})
