/**
 * @jest-environment node
 */
import { expireLocalProGrants, type GrantExpiryDeps } from '../expire-local-grants'

const NOW = new Date('2026-12-15T00:00:00Z')
const PAST = '2026-12-01T00:00:00Z'
const FUTURE = '2027-01-01T00:00:00Z'

type Row = Record<string, unknown>
type Pred = (row: Row) => boolean

/**
 * Parse the PostgREST `or=` filter forms this module uses:
 * comma-separated terms, each `col.eq.v` / `col.neq.v` / `col.is.null` or
 * `and(...)` of such terms. SQL three-valued logic: `neq` on NULL is false.
 */
function parseOr(expr: string): Pred {
  const terms: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === '(') depth++
    else if (expr[i] === ')') depth--
    else if (expr[i] === ',' && depth === 0) {
      terms.push(expr.slice(start, i))
      start = i + 1
    }
  }
  terms.push(expr.slice(start))
  const preds = terms.map(parseTerm)
  return (row) => preds.some((p) => p(row))
}

function parseTerm(term: string): Pred {
  if (term.startsWith('and(') && term.endsWith(')')) {
    const parts = term.slice(4, -1).split(',').map(parseTerm)
    return (row) => parts.every((p) => p(row))
  }
  const [col, op, ...rest] = term.split('.')
  const value = rest.join('.')
  if (op === 'eq') return (row) => row[col] != null && String(row[col]) === value
  if (op === 'neq') return (row) => row[col] != null && String(row[col]) !== value
  if (op === 'is' && value === 'null') return (row) => row[col] == null
  throw new Error(`unsupported filter term ${term}`)
}

/** In-memory Supabase stand-in that really applies the filters it is given. */
function fakeSupabase(
  tables: Record<string, Row[]>,
  errors: Partial<
    Record<
      | 'subscriptions.select'
      | 'subscriptions.update'
      | 'user_profiles.select'
      | 'user_profiles.update',
      string
    >
  > = {}
) {
  const calls: string[] = []
  const client = {
    from(table: string) {
      const filters: Pred[] = []
      let mode: 'select' | 'update' = 'select'
      let patch: Row = {}
      let limit = Infinity
      const builder = {
        select() {
          return builder
        },
        update(values: Row) {
          mode = 'update'
          patch = values
          return builder
        },
        eq(col: string, v: unknown) {
          filters.push((r) => r[col] != null && r[col] === v)
          return builder
        },
        is(col: string, v: null) {
          filters.push((r) => r[col] === v || r[col] === undefined)
          return builder
        },
        lt(col: string, v: string) {
          filters.push((r) => r[col] != null && String(r[col]) < v)
          return builder
        },
        in(col: string, vs: unknown[]) {
          filters.push((r) => vs.includes(r[col]))
          return builder
        },
        or(expr: string) {
          filters.push(parseOr(expr))
          return builder
        },
        order() {
          return builder
        },
        limit(n: number) {
          limit = n
          return builder
        },
        then(resolve: (v: unknown) => void) {
          const key = `${table}.${mode}` as keyof typeof errors
          calls.push(key)
          if (errors[key]) return resolve({ data: null, error: { message: errors[key] } })
          const matched = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
          const rows = matched.slice(0, limit)
          if (mode === 'update') for (const r of rows) Object.assign(r, patch)
          return resolve({ data: rows.map((r) => ({ ...r })), error: null })
        },
      }
      return builder
    },
  }
  return { client: client as unknown as GrantExpiryDeps['supabase'], calls }
}

const log = { info: jest.fn(), error: jest.fn() }

function sub(overrides: Row): Row {
  return {
    user_id: 'u',
    status: 'active',
    plan: 'referral_grant',
    stripe_subscription_id: null,
    stripe_customer_id: null,
    entitlement_payment_id: null,
    entitlement_trial_id: null,
    current_period_end: PAST,
    ...overrides,
  }
}

function profile(id: string, overrides: Row = {}): Row {
  return { id, subscription_tier: 'pro', pro_plan: null, ...overrides }
}

beforeEach(() => {
  log.info.mockReset()
  log.error.mockReset()
})

describe('expireLocalProGrants', () => {
  it('expires only active, past-end, non-Stripe grant rows', async () => {
    const subscriptions = [
      sub({ user_id: 'grant' }),
      sub({ user_id: 'legacy-null-plan', plan: null }),
      sub({ user_id: 'grant-not-yet-ended', current_period_end: FUTURE }),
      sub({ user_id: 'grant-already-expired', status: 'expired' }),
      sub({ user_id: 'grant-no-end', current_period_end: null }),
      // Stripe-backed rows, all past their period end:
      sub({
        user_id: 'stripe-monthly',
        plan: 'monthly',
        stripe_subscription_id: 'sub_1',
        stripe_customer_id: 'cus_1',
      }),
      sub({ user_id: 'stripe-lost-sub-id', plan: null, stripe_customer_id: 'cus_2' }),
      sub({ user_id: 'stripe-grant-label', stripe_subscription_id: 'sub_3' }),
      sub({
        user_id: 'lifetime-row',
        plan: 'lifetime',
        stripe_subscription_id: 'lifetime_pi_1',
        stripe_customer_id: 'cus_4',
      }),
      sub({ user_id: 'ledger-linked', entitlement_payment_id: 'pay-1' }),
      sub({ user_id: 'trial-linked', entitlement_trial_id: 'trial-1' }),
      sub({
        user_id: 'trialing-stripe',
        status: 'trialing',
        plan: 'monthly',
        stripe_subscription_id: 'sub_5',
        stripe_customer_id: 'cus_5',
      }),
    ]
    const before = subscriptions.map((r) => ({ ...r }))
    const profiles = subscriptions.map((r) => profile(String(r.user_id)))
    const { client } = fakeSupabase({ subscriptions, user_profiles: profiles })

    const result = await expireLocalProGrants({ supabase: client, log, now: () => NOW })

    expect(result.expiredUserIds.sort()).toEqual(['grant', 'legacy-null-plan'])
    expect(result.count).toBe(2)
    const changed = subscriptions.filter((r, i) => r.status !== before[i].status)
    expect(changed.map((r) => r.user_id).sort()).toEqual(['grant', 'legacy-null-plan'])
    expect(changed.every((r) => r.status === 'expired')).toBe(true)

    // Only the two expired users lose their leftover profile flag.
    const downgraded = profiles.filter((p) => p.subscription_tier === 'free').map((p) => p.id)
    expect(downgraded.sort()).toEqual(['grant', 'legacy-null-plan'])
    expect(log.error).not.toHaveBeenCalled()
  })

  it('leaves a lifetime member’s row and profile alone', async () => {
    const subscriptions = [sub({ user_id: 'lifer' }), sub({ user_id: 'plain' })]
    const profiles = [profile('lifer', { pro_plan: 'lifetime' }), profile('plain')]
    const { client } = fakeSupabase({ subscriptions, user_profiles: profiles })

    const result = await expireLocalProGrants({ supabase: client, log, now: () => NOW })

    expect(result).toEqual({ count: 1, expiredUserIds: ['plain'], skippedLifetime: 1 })
    expect(subscriptions[0].status).toBe('active')
    expect(profiles[0].subscription_tier).toBe('pro')
  })

  it('does not raise a free profile and keeps other tiers untouched', async () => {
    const subscriptions = [sub({ user_id: 'a' }), sub({ user_id: 'b' })]
    const profiles = [
      profile('a', { subscription_tier: 'free' }),
      profile('b', { subscription_tier: 'elite' }),
    ]
    const { client } = fakeSupabase({ subscriptions, user_profiles: profiles })

    await expireLocalProGrants({ supabase: client, log, now: () => NOW })

    expect(profiles.map((p) => p.subscription_tier)).toEqual(['free', 'elite'])
    expect(subscriptions.map((r) => r.status)).toEqual(['expired', 'expired'])
  })

  it('handles at most one batch per run', async () => {
    const subscriptions = ['a', 'b', 'c'].map((id) => sub({ user_id: id }))
    const { client } = fakeSupabase({ subscriptions, user_profiles: [] })

    const result = await expireLocalProGrants({
      supabase: client,
      log,
      now: () => NOW,
      batchSize: 2,
    })

    expect(result.count).toBe(2)
    expect(subscriptions.filter((r) => r.status === 'active')).toHaveLength(1)
  })

  it('reads once and writes nothing when no grant has expired', async () => {
    const { client, calls } = fakeSupabase({
      subscriptions: [sub({ user_id: 'a', current_period_end: FUTURE })],
      user_profiles: [profile('a')],
    })

    await expect(expireLocalProGrants({ supabase: client, log, now: () => NOW })).resolves.toEqual({
      count: 0,
      expiredUserIds: [],
      skippedLifetime: 0,
    })
    expect(calls).toEqual(['subscriptions.select'])
    expect(log.info).not.toHaveBeenCalled()
  })

  it('downgrades the profile before expiring the row', async () => {
    const { client, calls } = fakeSupabase({
      subscriptions: [sub({ user_id: 'a' })],
      user_profiles: [profile('a')],
    })

    await expireLocalProGrants({ supabase: client, log, now: () => NOW })

    expect(calls).toEqual([
      'subscriptions.select',
      'user_profiles.select',
      'user_profiles.update',
      'subscriptions.update',
    ])
  })

  it.each([
    ['subscriptions.select', 'candidate read'],
    ['user_profiles.select', 'lifetime check'],
    ['user_profiles.update', 'profile downgrade'],
    ['subscriptions.update', 'subscription expiry'],
  ] as const)('throws and logs when %s fails', async (failing, step) => {
    const subscriptions = [sub({ user_id: 'a' })]
    const profiles = [profile('a')]
    const { client } = fakeSupabase(
      { subscriptions, user_profiles: profiles },
      { [failing]: 'permission denied' }
    )

    await expect(expireLocalProGrants({ supabase: client, log, now: () => NOW })).rejects.toThrow(
      `grant expiry ${step} failed: permission denied`
    )
    expect(log.error).toHaveBeenCalledWith(`[grant-expiry] ${step} failed: permission denied`)
    // A failure before the row update never leaves the row expired.
    expect(subscriptions[0].status).toBe('active')
  })

  it('keeps the profile downgrade when only the row update fails, so the next run retries', async () => {
    const subscriptions = [sub({ user_id: 'a' })]
    const profiles = [profile('a')]
    const { client } = fakeSupabase(
      { subscriptions, user_profiles: profiles },
      { 'subscriptions.update': 'timeout' }
    )

    await expect(expireLocalProGrants({ supabase: client, log, now: () => NOW })).rejects.toThrow()
    // Row still active-but-expired: readers already treat it as free, and the
    // profile no longer says otherwise.
    expect(profiles[0].subscription_tier).toBe('free')
    expect(subscriptions[0].status).toBe('active')
  })
})
