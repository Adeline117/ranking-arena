/**
 * Moderation expiry (#955 D-09): clear expired temporary bans and group mutes.
 * The logic lives in lib/moderation/expire-moderation.ts and is shared with
 * the (unscheduled) /api/cron/expire-mutes route; `vercel.json` has no crons
 * under V1, so this job is the only scheduled writer. TypeScript readers
 * already decide by timestamp (`isBanned` / `isMuted`); clearing the stored
 * row is what lifts the ban for the SQL-side checks (`banned_at IS NULL`).
 * This processor only supplies the worker-side client and reports failures to
 * the daily digest.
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
  expireModerationState,
  type ModerationExpiryDeps,
  type ModerationExpiryResult,
} from '@/lib/moderation/expire-moderation'

/** Per-request ceiling so a hung Supabase call cannot wedge the worker slot. */
const REQUEST_TIMEOUT_MS = 30_000

function buildSupabase(): ModerationExpiryDeps['supabase'] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error(
      '[moderation-expiry] NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set'
    )
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    },
  })
}

const consoleLog: ModerationExpiryDeps['log'] = {
  info: (message, ...data) => console.log(message, ...data),
  error: (message, ...data) => console.error(message, ...data),
}

export async function processModerationExpiry(
  _job: Job,
  deps: Partial<ModerationExpiryDeps> = {}
): Promise<ModerationExpiryResult> {
  let result: ModerationExpiryResult
  try {
    result = await expireModerationState({
      ...deps,
      supabase: deps.supabase ?? buildSupabase(),
      log: deps.log ?? consoleLog,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[moderation-expiry] did not run: ${message}`)
    try {
      await alert(getConnection(), {
        sourceSlug: 'framework',
        phase: 0,
        tier: 'maint',
        message: `Moderation expiry (temp bans / group mutes) failed: ${message}`,
      })
    } catch (alertError) {
      // Keep the original failure as the job error.
      console.error('[moderation-expiry] digest alert failed:', alertError)
    }
    throw err
  }

  console.log(
    '[moderation-expiry]',
    JSON.stringify({ unbanned: result.unbannedUserIds.length, mutesCleared: result.mutesCleared })
  )
  return result
}
