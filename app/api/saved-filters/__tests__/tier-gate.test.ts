/**
 * The saved-filters gate must reach the same tier decision as the client
 * (`/api/subscription`): a Pro grant stored only on the profile and the legacy
 * `elite` tier are Pro, and a failed lookup is an outage, not "free".
 *
 * The paywall is forced on: with the default promo every tier passes.
 */

type QueryResult = { data: unknown; error: { message: string } | null }

jest.mock('@/lib/api/middleware', () => ({
  withAuth: (handler: (ctx: unknown) => unknown) => handler,
}))

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))

function client(subscription: QueryResult, profile: QueryResult) {
  const terminal = (result: QueryResult) => {
    const chain: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'in', 'order']) chain[method] = () => chain
    chain.maybeSingle = async () => result
    chain.limit = async () => ({ data: [], error: null })
    return chain
  }
  return {
    from: (table: string) => {
      if (table === 'subscriptions') return terminal(subscription)
      if (table === 'user_profiles') return terminal(profile)
      if (table === 'saved_filters') return terminal({ data: [], error: null })
      throw new Error(`unexpected table ${table}`)
    },
  }
}

async function getSavedFilters(subscription: QueryResult, profile: QueryResult) {
  let get: (ctx: unknown) => Promise<unknown> = async () => undefined
  jest.isolateModules(() => {
    get = jest.requireActual<{ GET: typeof get }>('../route').GET
  })
  const result = await get({ user: { id: 'user-1' }, supabase: client(subscription, profile) })
  return result instanceof Response ? { status: result.status } : { status: 200, body: result }
}

const none: QueryResult = { data: null, error: null }

describe('saved-filters tier gate (paywall on)', () => {
  const original = process.env.NEXT_PUBLIC_PRO_FREE_PROMO
  beforeAll(() => {
    process.env.NEXT_PUBLIC_PRO_FREE_PROMO = 'false'
  })
  afterAll(() => {
    process.env.NEXT_PUBLIC_PRO_FREE_PROMO = original
  })

  it('admits an active Pro subscription', async () => {
    const res = await getSavedFilters({ data: { tier: 'pro' }, error: null }, none)
    expect(res).toEqual({ status: 200, body: { filters: [] } })
  })

  it('admits the legacy elite tier', async () => {
    const res = await getSavedFilters({ data: { tier: 'elite' }, error: null }, none)
    expect(res.status).toBe(200)
  })

  it('admits a Pro grant that exists only on the profile', async () => {
    const res = await getSavedFilters(none, { data: { subscription_tier: 'pro' }, error: null })
    expect(res.status).toBe(200)
  })

  it('rejects a free user with 403', async () => {
    const res = await getSavedFilters(none, { data: { subscription_tier: 'free' }, error: null })
    expect(res.status).toBe(403)
  })

  it('answers 503, not 403, when the subscription lookup fails', async () => {
    const res = await getSavedFilters({ data: null, error: { message: 'timeout' } }, none)
    expect(res.status).toBe(503)
  })

  it('answers 503 when the profile lookup fails', async () => {
    const res = await getSavedFilters(none, { data: null, error: { message: 'timeout' } })
    expect(res.status).toBe(503)
  })
})
