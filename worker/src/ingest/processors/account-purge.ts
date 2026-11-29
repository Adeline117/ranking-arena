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

  let report: AccountPurgeReport
  try {
    report = await purgeExpiredDeletedAccounts({
      supabase: deps.supabase ?? buildSupabase(),
      cancelSubscription:
        deps.cancelSubscription !== undefined ? deps.cancelSubscription : buildCancelSubscription(),
      log: deps.log ?? consoleLog,
      now: deps.now,
      limit: deps.limit,
      deadlineMs: deps.deadlineMs,
    })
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

  if (report.failed > 0 || report.deferred > 0) {
    await digest(
      `account purge left ${report.failed} failed / ${report.deferred} deferred of ` +
        `${report.candidates} expired account(s): ${report.errors[0]}`
    )
  }
  console.log('[account-purge]', JSON.stringify({ ...report, errors: report.errors.length }))
  return report
}
