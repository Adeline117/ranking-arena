/**
 * Mark expired local (non-Stripe) Pro grant rows as `expired` (#955 D-02).
 *
 * Readers already treat such a row as over once its own `current_period_end`
 * has passed (`isExpiredLocalGrant`, #1091). This job makes the stored state
 * match: nothing renews a local grant, and the unscheduled
 * /api/cron/subscription-expiry route was its only writer. The ingest worker's
 * `maint:grant-expiry` job is the scheduled caller; the route calls the same
 * function. It must not import `server-only` modules — the Supabase client and
 * logger are injected so both runtimes (and unit tests) supply their own.
 *
 * Stripe rows are never touched: Stripe's webhooks own their state, and a
 * renewal can land after `current_period_end`.
 *
 * Order of writes, chosen so every intermediate state gives the same answer
 * as `resolveServerTier`:
 *   1. read a bounded batch of candidate rows;
 *   2. downgrade the leftover `user_profiles.subscription_tier = 'pro'` that
 *      creating the grant set (lifetime members excluded). While the row is
 *      still active-but-expired the readers already ignore that flag, so this
 *      changes no decision; but once the row stops being active the readers
 *      fall back to the flag, and a leftover 'pro' would re-grant Pro;
 *   3. one bounded UPDATE of the rows, with the full predicate repeated so a
 *      row converted to Stripe in between is skipped.
 * If step 3 fails the rows stay active and the next run retries; if step 2
 * fails nothing has changed.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { LOCAL_PRO_GRANT_PLAN } from '@/lib/referral/grant-identity'

export interface GrantExpiryLog {
  info(message: string, ...data: unknown[]): void
  error(message: string, ...data: unknown[]): void
}

export interface GrantExpiryDeps {
  supabase: SupabaseClient<Database>
  log: GrantExpiryLog
  now?: () => Date
  /** Rows handled per run; the rest are picked up by the next run. */
  batchSize?: number
}

// A type alias (not an interface) so it stays assignable to withCron's
// `Record<string, unknown>`-shaped result.
export type GrantExpiryResult = {
  /** Rows this run changed from active to expired. */
  count: number
  expiredUserIds: string[]
  /** Candidates left untouched because the profile holds a lifetime plan. */
  skippedLifetime: number
}

export const GRANT_EXPIRY_BATCH = 500

/**
 * PostgREST filter for "a local grant row", mirroring `isNonStripeProGrant`:
 * labelled grants, or legacy NULL-plan rows with no Stripe customer. A paid
 * row that merely lost its subscription id still has its customer id, so it
 * never matches. Combined with `stripe_subscription_id IS NULL` this also
 * excludes lifetime rows (`plan = 'lifetime'` / `lifetime_*` ids).
 */
const LOCAL_GRANT_OR = `plan.eq.${LOCAL_PRO_GRANT_PLAN},and(plan.is.null,stripe_customer_id.is.null)`

export async function expireLocalProGrants(deps: GrantExpiryDeps): Promise<GrantExpiryResult> {
  const { supabase, log } = deps
  const nowIso = (deps.now?.() ?? new Date()).toISOString()
  const batchSize = deps.batchSize ?? GRANT_EXPIRY_BATCH

  const fail = (step: string, message: string): never => {
    log.error(`[grant-expiry] ${step} failed: ${message}`)
    throw new Error(`grant expiry ${step} failed: ${message}`)
  }

  // 1. Candidates. Rows linked to the Stripe entitlement ledger are excluded
  //    too, even though a local grant never carries those links.
  const { data: candidates, error: candidateError } = await supabase
    .from('subscriptions')
    .select('user_id')
    .eq('status', 'active')
    .is('stripe_subscription_id', null)
    .is('entitlement_payment_id', null)
    .is('entitlement_trial_id', null)
    .or(LOCAL_GRANT_OR)
    .lt('current_period_end', nowIso)
    .order('current_period_end', { ascending: true })
    .limit(batchSize)
  if (candidateError) fail('candidate read', candidateError.message)
  const candidateIds = (candidates ?? []).map((row) => row.user_id)
  if (candidateIds.length === 0) return { count: 0, expiredUserIds: [], skippedLifetime: 0 }

  // A lifetime member keeps Pro through the profile whatever this row says,
  // and `resolveServerTier` reads that through `pro_plan`, not
  // `subscription_tier`. Leave both their row and their profile alone, as the
  // old cron did.
  const { data: lifetimeProfiles, error: lifetimeError } = await supabase
    .from('user_profiles')
    .select('id')
    .in('id', candidateIds)
    .eq('pro_plan', 'lifetime')
  if (lifetimeError) fail('lifetime check', lifetimeError.message)
  const lifetime = new Set((lifetimeProfiles ?? []).map((row) => row.id))
  const userIds = candidateIds.filter((id) => !lifetime.has(id))
  if (userIds.length === 0) {
    return { count: 0, expiredUserIds: [], skippedLifetime: lifetime.size }
  }

  // 2. Leftover profile flag. NULL pro_plan must still downgrade.
  const { error: profileError } = await supabase
    .from('user_profiles')
    .update({ subscription_tier: 'free', updated_at: nowIso })
    .in('id', userIds)
    .eq('subscription_tier', 'pro')
    .or('pro_plan.is.null,pro_plan.neq.lifetime')
  if (profileError) fail('profile downgrade', profileError.message)

  // 3. The rows themselves: one bounded statement, full predicate repeated.
  const { data: expired, error: expireError } = await supabase
    .from('subscriptions')
    .update({ status: 'expired', updated_at: nowIso })
    .in('user_id', userIds)
    .eq('status', 'active')
    .is('stripe_subscription_id', null)
    .is('entitlement_payment_id', null)
    .is('entitlement_trial_id', null)
    .or(LOCAL_GRANT_OR)
    .lt('current_period_end', nowIso)
    .select('user_id')
  if (expireError) fail('subscription expiry', expireError.message)

  const expiredUserIds = (expired ?? []).map((row) => row.user_id)
  if (expiredUserIds.length > 0) {
    log.info(`[grant-expiry] expired ${expiredUserIds.length} local Pro grant(s)`)
  }
  return { count: expiredUserIds.length, expiredUserIds, skippedLifetime: lifetime.size }
}
