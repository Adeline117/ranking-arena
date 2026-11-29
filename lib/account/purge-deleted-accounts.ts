/**
 * Hard-delete accounts whose 30-day deletion grace period has passed.
 *
 * `POST /api/account/delete` only schedules the deletion
 * (`deletion_scheduled_at = now + 30 days`); this is the one place that
 * actually erases the account. It is shared by the cron route and the ingest
 * worker's `maint:account-purge` job, so it must not import `server-only`
 * modules — every side-effecting dependency is injected.
 *
 * Safety properties:
 *   - The database decides eligibility. `purge_deleted_account_group_edges`
 *     re-checks, under the profile row lock and on the database clock, that the
 *     account is still pending deletion and past its deadline. It runs BEFORE
 *     any irreversible step (Stripe cancel, Auth delete), so a host with a fast
 *     clock or an account restored after the listing query is skipped, never
 *     erased. `restore_pending_account` refuses once the deadline has passed,
 *     so an account cannot be restored after that check succeeds.
 *   - Idempotent: every step can be repeated. A run that stops half-way leaves
 *     the account pending and the next run finishes it.
 *   - Bounded: at most `limit` accounts and `deadlineMs` per run.
 *   - Never erases an account while a recurring charge may still exist. With
 *     no Stripe canceller the account is deferred, not deleted.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import { RENEWABLE_SUBSCRIPTION_STATUSES } from '@/lib/auth/deletion-ban'

export const ACCOUNT_PURGE_DEFAULT_LIMIT = 100
export const ACCOUNT_PURGE_DEFAULT_DEADLINE_MS = 45_000

export interface AccountPurgeLog {
  info(message: string, ...data: unknown[]): void
  warn(message: string, ...data: unknown[]): void
  error(message: string, ...data: unknown[]): void
}

export interface AccountPurgeDeps {
  supabase: SupabaseClient<Database>
  /**
   * Cancels a recurring Stripe subscription. `null` means this runtime has no
   * Stripe credential: accounts that still hold a renewable recurring
   * subscription are deferred (reported, left pending).
   */
  cancelSubscription: ((subscriptionId: string) => Promise<void>) | null
  log: AccountPurgeLog
  now?: () => Date
  limit?: number
  deadlineMs?: number
}

export interface AccountPurgeReport {
  /** Accounts the listing query returned. */
  candidates: number
  purged: number
  /** The database said the account is not (or no longer) eligible. */
  skipped: number
  /** Recurring subscription still active and no Stripe canceller available. */
  deferred: number
  failed: number
  /** Candidates not attempted because the time budget ran out. */
  notAttempted: number
  /** One message per failed/deferred account (user id only, no PII). */
  errors: string[]
}

type Outcome = 'purged' | 'skipped' | 'deferred'

/** Statuses the purge RPC returns when the account must not be erased. */
const INELIGIBLE_STATUSES = new Set([
  'account_active',
  'grace_period_active',
  'not_scheduled',
  'not_found',
])

function isPurgedResult(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const result = value as Record<string, unknown>
  const count = (key: string) => {
    const n = result[key]
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
  }
  const memberships = count('memberships_removed')
  const bans = count('bans_removed')
  const owners = count('owner_memberships_removed')
  return (
    result.status === 'purged' &&
    memberships !== null &&
    bans !== null &&
    owners !== null &&
    owners <= memberships
  )
}

function ineligibleStatus(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const status = (value as Record<string, unknown>).status
  return typeof status === 'string' && INELIGIBLE_STATUSES.has(status) ? status : null
}

async function purgeOne(
  userId: string,
  { supabase, cancelSubscription, log }: AccountPurgeDeps
): Promise<Outcome> {
  // 1. Database-side eligibility check + group edge purge. Auth deletes the
  //    parent row first and then cascades group edges; the edge triggers take
  //    the same advisory locks as join/moderation, so the edges are purged in
  //    canonical lock order before Auth is touched.
  const { data: purgeResult, error: purgeError } = await supabase.rpc(
    'purge_deleted_account_group_edges',
    { p_user_id: userId }
  )
  if (purgeError) throw new Error(`Group edge purge failed: ${purgeError.message}`)
  const ineligible = ineligibleStatus(purgeResult)
  if (ineligible) {
    log.warn(`[account-purge] skipped ${userId}: database reports ${ineligible}`)
    return 'skipped'
  }
  if (!isPurgedResult(purgeResult)) {
    throw new Error('Group edge purge returned an invalid or incomplete result')
  }

  // 2. Never erase the user while a recurring charge may still exist. A failed
  //    Stripe cancellation leaves the account pending for the next run.
  const { data: subscription, error: subscriptionError } = await supabase
    .from('subscriptions')
    .select('stripe_subscription_id, status, plan')
    .eq('user_id', userId)
    .in('status', [...RENEWABLE_SUBSCRIPTION_STATUSES])
    .limit(1)
    .maybeSingle()
  if (subscriptionError) {
    throw new Error(`Subscription lookup failed: ${subscriptionError.message}`)
  }

  const subscriptionId = subscription?.stripe_subscription_id ?? null
  const isLifetime = subscription?.plan === 'lifetime' || subscriptionId?.startsWith('lifetime_')
  if (subscriptionId && !isLifetime) {
    if (!cancelSubscription) return 'deferred'
    await cancelSubscription(subscriptionId)
    log.info(`[account-purge] cancelled Stripe subscription ${subscriptionId} for user ${userId}`)
  }

  // 3. Hard delete from Auth. 404 = a previous run already deleted it.
  const { error: deleteError } = await supabase.auth.admin.deleteUser(userId)
  if (deleteError) {
    if (deleteError.status !== 404) throw new Error(`Auth delete failed: ${deleteError.message}`)
    log.warn(`[account-purge] Auth user ${userId} was already deleted`)
  }

  // 4. Delete the profile row (normally already gone through the Auth cascade).
  const { error: profileError } = await supabase.from('user_profiles').delete().eq('id', userId)
  if (profileError) throw new Error(`Profile delete failed: ${profileError.message}`)

  return 'purged'
}

/**
 * Purge every account whose deletion deadline has passed. Throws only when the
 * listing query itself fails; per-account failures are logged and reported.
 */
export async function purgeExpiredDeletedAccounts(
  deps: AccountPurgeDeps
): Promise<AccountPurgeReport> {
  const { supabase, log } = deps
  const now = deps.now ?? (() => new Date())
  const limit = deps.limit ?? ACCOUNT_PURGE_DEFAULT_LIMIT
  const deadlineMs = deps.deadlineMs ?? ACCOUNT_PURGE_DEFAULT_DEADLINE_MS
  const startedAt = now().getTime()

  const { data: expired, error } = await supabase
    .from('user_profiles')
    .select('id')
    .not('deleted_at', 'is', null)
    .lt('deletion_scheduled_at', new Date(startedAt).toISOString())
    .order('deletion_scheduled_at', { ascending: true })
    .limit(limit)
  if (error) {
    log.error('[account-purge] listing expired accounts failed:', error)
    throw new Error(`Listing expired accounts failed: ${error.message}`)
  }

  const report: AccountPurgeReport = {
    candidates: expired?.length ?? 0,
    purged: 0,
    skipped: 0,
    deferred: 0,
    failed: 0,
    notAttempted: 0,
    errors: [],
  }

  // Sequential on purpose: each account takes row + advisory locks shared with
  // group moderation, and the volume is a handful of accounts per run.
  for (const [index, account] of (expired ?? []).entries()) {
    if (now().getTime() - startedAt >= deadlineMs) {
      report.notAttempted = report.candidates - index
      log.warn(
        `[account-purge] time budget reached; ${report.notAttempted} account(s) left for the next run`
      )
      break
    }
    try {
      const outcome = await purgeOne(account.id, deps)
      report[outcome]++
      if (outcome === 'deferred') {
        const message = `Deferred ${account.id}: recurring subscription is still active and no Stripe canceller is configured`
        report.errors.push(message)
        log.error(`[account-purge] ${message}`)
      }
    } catch (err) {
      report.failed++
      const message = `Failed to delete ${account.id}: ${err instanceof Error ? err.message : String(err)}`
      report.errors.push(message)
      log.error(`[account-purge] ${message}`)
    }
  }

  return report
}

/**
 * How many accounts are past their deletion deadline, without touching any of
 * them. Used while the purge is not enabled on a host, so the backlog is
 * visible before anything is erased.
 */
export async function countExpiredDeletedAccounts(
  supabase: SupabaseClient<Database>,
  log: AccountPurgeLog,
  now: Date = new Date()
): Promise<number> {
  const { count, error } = await supabase
    .from('user_profiles')
    .select('id', { count: 'exact', head: true })
    .not('deleted_at', 'is', null)
    .lt('deletion_scheduled_at', now.toISOString())
  if (error) {
    log.error('[account-purge] counting expired accounts failed:', error)
    throw new Error(`Counting expired accounts failed: ${error.message}`)
  }
  return count ?? 0
}
