/**
 * Account purge (#431): hard-delete accounts whose 30-day deletion grace
 * period has passed. The purge itself lives in
 * lib/account/purge-deleted-accounts.ts and is shared with the (unscheduled)
 * /api/cron/cleanup-deleted-accounts route; this processor only supplies the
 * worker-side clients and reports problems to the daily digest.
 *
 * Credentials (worker/.env):
 *   - NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY: required (the same
 *     pair RAW storage already uses). Missing → the job fails.
 *   - ACCOUNT_PURGE_ENABLED=1: required before anything is erased. Erasing an
 *     account cannot be undone, so a worker release must not start doing it
 *     as a side effect. Without the flag the job only counts the accounts
 *     past their deadline and reports that number to the daily digest.
 *   - STRIPE_SECRET_KEY: optional. Without it, accounts that still hold a
 *     renewable recurring subscription are deferred (left pending, reported);
 *     every other expired account is still purged.
 */

import type { Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import Stripe from 'stripe'
import { getConnection } from '../../connection'
import { alert } from '@/lib/ingest/alerting'
import { STRIPE_API_VERSION } from '@/lib/stripe/version'
import type { Database } from '@/lib/supabase/database.types'
import {
  countExpiredDeletedAccounts,
  purgeExpiredDeletedAccounts,
  type AccountPurgeDeps,
  type AccountPurgeReport,
} from '@/lib/account/purge-deleted-accounts'

/** Per-request ceiling so a hung Supabase call cannot wedge the worker slot. */
const REQUEST_TIMEOUT_MS = 30_000

function buildSupabase(): AccountPurgeDeps['supabase'] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('[account-purge] NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    },
  })
}

function buildCancelSubscription(): AccountPurgeDeps['cancelSubscription'] {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim()
  if (!secretKey) return null
  const stripe = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: REQUEST_TIMEOUT_MS,
  })
  return async (subscriptionId) => {
    await stripe.subscriptions.cancel(subscriptionId)
  }
}

const consoleLog: AccountPurgeDeps['log'] = {
  info: (message, ...data) => console.log(message, ...data),
  warn: (message, ...data) => console.warn(message, ...data),
  error: (message, ...data) => console.error(message, ...data),
}

export async function processAccountPurge(
  _job: Job,
  deps: Partial<AccountPurgeDeps> = {}
): Promise<AccountPurgeReport> {
  const redis = getConnection()
  const digest = (message: string) =>
    alert(redis, { sourceSlug: 'framework', phase: 0, tier: 'maint', message })

  const enabled = process.env.ACCOUNT_PURGE_ENABLED === '1'
  let report: AccountPurgeReport
  try {
    const supabase = deps.supabase ?? buildSupabase()
    const log = deps.log ?? consoleLog
    if (enabled) {
      report = await purgeExpiredDeletedAccounts({
        supabase,
        cancelSubscription:
          deps.cancelSubscription !== undefined
            ? deps.cancelSubscription
            : buildCancelSubscription(),
        log,
        now: deps.now,
        limit: deps.limit,
        deadlineMs: deps.deadlineMs,
      })
    } else {
      const waiting = await countExpiredDeletedAccounts(supabase, log, deps.now?.())
      report = {
        candidates: waiting,
        purged: 0,
        skipped: 0,
        deferred: 0,
        failed: 0,
        notAttempted: waiting,
        errors: [],
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[account-purge] did not run: ${message}`)
    try {
      await digest(`account purge did not run: ${message}`)
    } catch (alertError) {
      // Keep the original failure as the job error.
      console.error('[account-purge] digest alert failed:', alertError)
    }
    throw err
  }

  if (!enabled) {
    if (report.candidates > 0) {
      await digest(
        `account purge is not enabled on this host: ${report.candidates} account(s) are past ` +
          'their deletion deadline and still hold personal data (set ACCOUNT_PURGE_ENABLED=1)'
      )
    }
    console.log('[account-purge] not enabled;', JSON.stringify({ waiting: report.candidates }))
    return report
  }

  if (report.failed > 0 || report.deferred > 0) {
    await digest(
      `account purge left ${report.failed} failed / ${report.deferred} deferred of ` +
        `${report.candidates} expired account(s): ${report.errors[0]}`
    )
  }
  console.log('[account-purge]', JSON.stringify({ ...report, errors: report.errors.length }))
  return report
}
