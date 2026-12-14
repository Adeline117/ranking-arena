import type { SupabaseClient } from '@supabase/supabase-js'
import { resolveServerTier } from '../resolve-server-tier'

jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))

type Result = { data: unknown; error: { message: string } | null }

function client(results: { subscriptions: Result; user_profiles?: Result }) {
  const from = jest.fn((table: 'subscriptions' | 'user_profiles') => {
    const builder: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'in']) builder[method] = jest.fn(() => builder)
    builder.maybeSingle = jest.fn(async () => results[table] ?? { data: null, error: null })
    return builder
  })
  return { supabase: { from } as unknown as SupabaseClient, from }
}

describe('resolveServerTier', () => {
  it('uses an active subscription row', async () => {
    const { supabase, from } = client({ subscriptions: { data: { tier: 'pro' }, error: null } })

    await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({ ok: true, tier: 'pro' })
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('honours a Pro grant stored only on the profile (NFT / admin)', async () => {
    const { supabase } = client({
      subscriptions: { data: null, error: null },
      user_profiles: { data: { subscription_tier: 'pro' }, error: null },
    })

    await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({ ok: true, tier: 'pro' })
  })

  it('is free only when both reads succeed and neither grants Pro', async () => {
    const { supabase } = client({
      subscriptions: { data: null, error: null },
      user_profiles: { data: { subscription_tier: 'free' }, error: null },
    })

    await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({ ok: true, tier: 'free' })
  })

  it.each([
    [{ subscriptions: { data: null, error: { message: 'multiple rows' } } }],
    [
      {
        subscriptions: { data: null, error: null },
        user_profiles: { data: null, error: { message: 'db down' } },
      },
    ],
  ])('reports a failed lookup instead of answering free', async (results) => {
    const { supabase } = client(results)

    await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({
      ok: false,
      reason: 'lookup_failed',
    })
  })

  describe('local (non-Stripe) grants', () => {
    const expiredGrant = {
      tier: 'pro',
      plan: 'referral_grant',
      stripe_subscription_id: null,
      stripe_customer_id: null,
      current_period_end: '2020-01-01T00:00:00Z',
    }

    it('is free once the grant period has ended, despite the leftover profile flag', async () => {
      const { supabase } = client({
        subscriptions: { data: expiredGrant, error: null },
        user_profiles: { data: { subscription_tier: 'pro', pro_plan: null }, error: null },
      })

      await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({
        ok: true,
        tier: 'free',
      })
    })

    it('keeps a lifetime member Pro after an expired grant', async () => {
      const { supabase } = client({
        subscriptions: { data: expiredGrant, error: null },
        user_profiles: { data: { subscription_tier: 'pro', pro_plan: 'lifetime' }, error: null },
      })

      await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({
        ok: true,
        tier: 'pro',
      })
    })

    it('is Pro while the grant period is still running', async () => {
      const { supabase, from } = client({
        subscriptions: {
          data: { ...expiredGrant, current_period_end: '2999-01-01T00:00:00Z' },
          error: null,
        },
      })

      await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({
        ok: true,
        tier: 'pro',
      })
      expect(from).toHaveBeenCalledTimes(1)
    })

    it('does not expire a Stripe subscription that is past its period end', async () => {
      const { supabase } = client({
        subscriptions: {
          data: { ...expiredGrant, plan: 'monthly', stripe_subscription_id: 'sub_1' },
          error: null,
        },
      })

      await expect(resolveServerTier(supabase, 'user-1')).resolves.toEqual({
        ok: true,
        tier: 'pro',
      })
    })
  })
})
