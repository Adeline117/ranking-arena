/**
 * Flash news (#955 R-05): fetch crypto RSS feeds and store new items in
 * `flash_news` (homepage NewsFlash sidebar). The logic lives in
 * lib/flash-news/fetch-and-store.ts and is shared with the (unscheduled)
 * /api/cron/flash-news-fetch route; `vercel.json` has no crons under V1, so
 * this job is the only scheduled writer. This processor only supplies the
 * worker-side client and reports problems to the daily digest.
 *
 * Credentials (worker/.env):
 *   - NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY: required (the same
 *     pair RAW storage and the account purge already use). Missing → the job
 *     fails.
 * Outbound: api.rss2json.com (feeds) and the free Google gtx endpoint (title
 * translation, best-effort). No API key is needed for either.
 */

import type { Job } from 'bullmq'
import { createClient } from '@supabase/supabase-js'
import { getConnection } from '../../connection'
import { alert } from '@/lib/ingest/alerting'
import type { Database } from '@/lib/supabase/database.types'
import {
  fetchAndStoreFlashNews,
  RSS_FEEDS,
  type FlashNewsFetchDeps,
  type FlashNewsFetchResult,
} from '@/lib/flash-news/fetch-and-store'

/** Per-request ceiling so a hung Supabase call cannot wedge the worker slot. */
const REQUEST_TIMEOUT_MS = 30_000

function buildSupabase(): FlashNewsFetchDeps['supabase'] {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('[flash-news] NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set')
  }
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    },
  })
}

const consoleLog: FlashNewsFetchDeps['log'] = {
  info: (message, ...data) => console.log(message, ...data),
  warn: (message, ...data) => console.warn(message, ...data),
  error: (message, ...data) => console.error(message, ...data),
}

export async function processFlashNews(
  _job: Job,
  deps: Partial<FlashNewsFetchDeps> = {}
): Promise<FlashNewsFetchResult> {
  const redis = getConnection()
  const digest = (message: string) =>
    alert(redis, { sourceSlug: 'framework', phase: 0, tier: 'maint', message })

  let result: FlashNewsFetchResult
  try {
    result = await fetchAndStoreFlashNews({
      ...deps,
      supabase: deps.supabase ?? buildSupabase(),
      log: deps.log ?? consoleLog,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[flash-news] did not run: ${message}`)
    try {
      await digest(`flash news fetch failed: ${message}`)
    } catch (alertError) {
      // Keep the original failure as the job error.
      console.error('[flash-news] digest alert failed:', alertError)
    }
    throw err
  }

  // Every feed empty or unreachable (rss2json down / rate-limited): nothing
  // was written, so the sidebar goes stale without any job failure.
  if (result.count === 0 && result.message === 'No items fetched') {
    await digest(`flash news fetched no items from any of ${RSS_FEEDS.length} feeds`)
  }
  console.log('[flash-news]', JSON.stringify(result))
  return result
}
