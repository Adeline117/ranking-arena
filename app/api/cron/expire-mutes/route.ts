/**
 * Expire Mutes & Temp Bans Cron
 * GET /api/cron/expire-mutes
 *
 * Clears expired group mutes and expired temporary bans. Nothing schedules
 * this route under V1 (`vercel.json` has no crons); the scheduled caller of
 * the same logic is the ingest worker's `maint:moderation-expiry` job (#955
 * D-09). Readers decide by timestamp (`isBanned` / `isMuted`), so this only
 * tidies stored state. The route stays as a manual entry point.
 */

import { NextRequest } from 'next/server'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import logger from '@/lib/logger'
import { withCron } from '@/lib/api/with-cron'
import { expireModerationState } from '@/lib/moderation/expire-moderation'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

export const GET = withCron(
  'expire-mutes',
  async (_request: NextRequest) => {
    return expireModerationState({ supabase: getSupabaseAdmin(), log: logger })
  },
  { maxDurationSec: maxDuration }
)
