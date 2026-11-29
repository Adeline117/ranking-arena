/**
 * Cleanup Deleted Accounts Cron
 * GET /api/cron/cleanup-deleted-accounts
 *
 * Hard-deletes users whose 30-day grace period has passed. Nothing schedules
 * this route under V1; the scheduled caller of the same purge is the ingest
 * worker's `maint:account-purge` job. The route stays as a manual entry point.
 */

import { NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import logger from '@/lib/logger'
import { withCron } from '@/lib/api/with-cron'
import { getStripe } from '@/lib/stripe'
import { purgeExpiredDeletedAccounts } from '@/lib/account/purge-deleted-accounts'

export const runtime = 'nodejs'
export const preferredRegion = 'sfo1'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const GET = withCron(
  'cleanup-deleted-accounts',
  async (_request: NextRequest) => {
    const report = await purgeExpiredDeletedAccounts({
      supabase: getSupabaseAdmin(),
      cancelSubscription: async (subscriptionId) => {
        await getStripe().subscriptions.cancel(subscriptionId)
      },
      log: logger,
    })

    if (report.candidates === 0) {
      return { count: 0, message: 'No accounts to cleanup' }
    }

    if (report.failed > 0) {
      throw new Error(
        `Failed to permanently delete ${report.failed}/${report.candidates} account(s): ${report.errors[0]}`
      )
    }

    return {
      count: report.purged,
      total: report.candidates,
      skipped: report.skipped,
      notAttempted: report.notAttempted,
    }
  },
  { maxDurationSec: maxDuration }
)
