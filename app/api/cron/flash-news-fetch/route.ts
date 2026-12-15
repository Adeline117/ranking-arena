/**
 * POST /api/cron/flash-news-fetch
 * Fetches crypto news from RSS feeds and inserts into flash_news table.
 *
 * Nothing schedules this route under V1 (`vercel.json` has no crons); the
 * scheduled caller of the same logic is the ingest worker's `maint:flash-news`
 * job (#955 R-05). The route stays as a manual entry point.
 */
import { NextRequest } from 'next/server'
import logger from '@/lib/logger'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { withCron } from '@/lib/api/with-cron'
import { fetchAndStoreFlashNews } from '@/lib/flash-news/fetch-and-store'

export const dynamic = 'force-dynamic'
// Bumped 30→60 for the ingest-time title pre-translation (U7-5): each new item
// fans out 3 free gtx calls (zh/ja/ko). Translation is best-effort + bounded
// (small batches, per-call timeout) so it never actually approaches this, but
// the extra headroom guarantees a slow gtx run can't truncate the insert.
export const maxDuration = 60

const handler = withCron(
  'flash-news-fetch',
  async (_req: NextRequest) => {
    return fetchAndStoreFlashNews({ supabase: getSupabaseAdmin(), log: logger })
  },
  { maxDurationSec: maxDuration }
)

// Vercel Cron sends GET requests
export const GET = handler
export async function POST(req: NextRequest) {
  return handler(req)
}
