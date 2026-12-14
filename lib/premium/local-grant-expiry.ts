import { isNonStripeProGrant, type SubscriptionIdentityRow } from '@/lib/referral/grant-identity'

/**
 * Read-side expiry for locally granted (non-Stripe) Pro rows.
 *
 * A Stripe subscription's end is maintained by Stripe's webhooks, and a renewal
 * webhook can arrive after `current_period_end`, so Stripe rows are never
 * expired here. A local grant has no such authority: nothing will ever renew
 * it, and the only writer that marks it expired is a scheduled job. Readers
 * therefore treat it as over once its own `current_period_end` has passed.
 */

export type GrantExpiryRow = SubscriptionIdentityRow & {
  current_period_end?: string | null
}

export function isExpiredLocalGrant(
  row: GrantExpiryRow | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!row || !isNonStripeProGrant(row) || !row.current_period_end) return false
  const endMs = Date.parse(row.current_period_end)
  return !Number.isNaN(endMs) && endMs <= nowMs
}

/**
 * Does the profile alone grant Pro?
 *
 * Normally `subscription_tier = 'pro'` counts (NFT / admin grants). Creating a
 * local grant also sets that flag, so once the grant has expired the flag is
 * its leftover and proves nothing; only a lifetime plan still counts then.
 * Same rule the expiry job applies when it downgrades the profile.
 */
export function profileGrantsPro(
  profile: { subscription_tier?: string | null; pro_plan?: string | null } | null | undefined,
  options: { afterExpiredLocalGrant: boolean }
): boolean {
  if (!profile) return false
  if (options.afterExpiredLocalGrant) return profile.pro_plan === 'lifetime'
  return profile.subscription_tier === 'pro'
}
