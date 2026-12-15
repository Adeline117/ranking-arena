/**
 * Local Pro grant expiry (#955 D-02): mark gifted (non-Stripe) subscription
 * rows whose own period has ended as `expired`. The logic lives in
 * lib/premium/expire-local-grants.ts and is shared with the (unscheduled)
 * /api/cron/subscription-expiry route; `vercel.json` has no crons under V1, so
 * this job is the only scheduled writer. Stripe rows are never matched. This
 * processor only supplies the worker-side client and reports failures to the
 * daily digest.
 *
 * Credentials (worker/.env):
 *   - NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY: required (the same
 *     pair RAW storage and the account purge already use). Missing → the job
 *     fails.
 * No outbound calls besides Supabase.
 */

import type { Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getConnection } from '../../connection'
import { alert } from '@/lib/ingest/alerting'
import type { Database } from '@/lib/supabase/database.types'
import {
  expireLocalProGrants,
  type GrantExpiryDeps,
  type GrantExpiryResult,
} from '@/lib/premium/expire-local-grants'

/** Per-request ceiling so a hung Supabase call cannot wedge the worker slot. */
const REQUEST_TIMEOUT_MS = 30_000

function buildSupabase(): GrantExpiryDeps['supabase'] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('[grant-expiry] NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    },
  })
}

const consoleLog: GrantExpiryDeps['log'] = {
  info: (message, ...data) => console.log(message, ...data),
  error: (message, ...data) => console.error(message, ...data),
}

export async function processGrantExpiry(
  _job: Job,
  deps: Partial<GrantExpiryDeps> = {}
): Promise<GrantExpiryResult> {
  let result: GrantExpiryResult
  try {
    result = await expireLocalProGrants({
      ...deps,
      supabase: deps.supabase ?? buildSupabase(),
      log: deps.log ?? consoleLog,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[grant-expiry] did not run: ${message}`)
    try {
      await alert(getConnection(), {
        sourceSlug: 'framework',
        phase: 0,
        tier: 'maint',
        message: `Pro grant expiry failed: ${message}`,
      })
    } catch (alertError) {
      // Keep the original failure as the job error.
      console.error('[grant-expiry] digest alert failed:', alertError)
    }
    throw err
  }

  console.log(
    '[grant-expiry]',
    JSON.stringify({ count: result.count, skippedLifetime: result.skippedLifetime })
  )
  return result
}
