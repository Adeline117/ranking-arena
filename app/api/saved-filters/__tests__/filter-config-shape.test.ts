/**
 * filter_config is stored as JSON: only the fields the client's FilterConfig
 * has may reach the database (grade included), unknown keys are dropped.
 */

jest.mock('@/lib/api/middleware', () => ({
  withAuth: (handler: (ctx: unknown) => unknown) => handler,
}))
jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))
jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}))
jest.mock('@/lib/premium/resolve-server-tier', () => ({
  resolveServerTier: async () => ({ ok: true, tier: 'pro' }),
}))
jest.mock('@/lib/types/premium', () => ({
  ...jest.requireActual('@/lib/types/premium'),
  hasFeatureAccess: () => true,
}))

import { POST } from '../route'

function client(insert: jest.Mock) {
  return {
    from: () => ({
      select: () => ({ eq: async () => ({ count: 0, error: null }) }),
      insert: (row: unknown) => {
        insert(row)
        return { select: () => ({ single: async () => ({ data: { id: 'f1' }, error: null }) }) }
      },
    }),
  }
}

async function save(filter_config: unknown) {
  const insert = jest.fn()
  const request = { json: async () => ({ name: 'Mine', filter_config }) }
  const result = await (POST as unknown as (ctx: unknown) => Promise<unknown>)({
    user: { id: 'user-1' },
    supabase: client(insert),
    request,
  })
  return { result, insert }
}

describe('POST /api/saved-filters filter_config', () => {
  it('keeps grade and drops unknown keys before storing', async () => {
    const { result, insert } = await save({ grade: 'A', roi_min: 5, injected: { a: 1 } })
    expect(result).toMatchObject({ filter: { id: 'f1' }, created: true })
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ filter_config: { grade: 'A', roi_min: 5 } })
    )
  })

  it('rejects a grade outside S–D', async () => {
    const { result, insert } = await save({ grade: 'Z' })
    expect((result as Response).status).toBe(400)
    expect(insert).not.toHaveBeenCalled()
  })
})
