/**
 * Fetch crypto news from RSS feeds and store new items in `flash_news`.
 *
 * Shared by the (unscheduled) /api/cron/flash-news-fetch route and the ingest
 * worker's `maint:flash-news` job: `vercel.json` has no crons under V1, so the
 * worker is the only scheduled writer of `flash_news` (#955 R-05). It must not
 * import `server-only` modules — the Supabase client, logger, fetch and
 * translator are injected so both runtimes (and unit tests) supply their own.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'
import {
  classifyCategory,
  isCryptoRelevant,
  type CanonicalCategory,
} from '@/lib/flash-news/classify'
import { translateText, type TranslateTarget } from '@/lib/services/translate-server'

export interface FlashNewsLog {
  info(message: string, ...data: unknown[]): void
  warn(message: string, ...data: unknown[]): void
  error(message: string, ...data: unknown[]): void
}

export interface FlashNewsFetchDeps {
  supabase: SupabaseClient<Database>
  log: FlashNewsLog
  /** Defaults to the global fetch (rss2json). */
  fetch?: typeof fetch
  /** Defaults to the free gtx translator; returns null on failure. */
  translate?: (
    text: string,
    target: TranslateTarget,
    source: TranslateTarget,
    timeoutMs: number
  ) => Promise<string | null>
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

// A type alias (not an interface) so it stays assignable to withCron's
// `Record<string, unknown>`-shaped result.
export type FlashNewsFetchResult = {
  count: number
  message?: string
  total_fetched?: number
}

interface RSSItem {
  title: string
  description?: string
  link?: string
  author?: string
  pubDate?: string
}

export interface FeedConfig {
  url: string
  platform: string
  // Fallback category, used only when the content classifier finds no keyword match.
  category: CanonicalCategory
}

export interface FlashNewsItem {
  title: string
  content: string | null
  source: string
  source_url: string | null
  category: string
  importance: 'normal' | 'important' | 'breaking'
  published_at: string
}

// Content-based category classifier (U7-3) + non-crypto filter live in
// lib/flash-news/classify.ts. classifyCategory OVERRIDES the source's hardcoded
// category; output is restricted to the 5 canonical categories the UI knows.

export const RSS_FEEDS: FeedConfig[] = [
  {
    url: 'https://www.coindesk.com/arc/outboundfeeds/rss/',
    platform: 'CoinDesk',
    category: 'btc_eth',
  },
  { url: 'https://cointelegraph.com/rss', platform: 'CoinTelegraph', category: 'btc_eth' },
  {
    url: 'https://bitcoinmagazine.com/.rss/full/',
    platform: 'Bitcoin Magazine',
    category: 'btc_eth',
  },
  { url: 'https://decrypt.co/feed', platform: 'Decrypt', category: 'altcoin' },
  { url: 'https://www.theblock.co/rss.xml', platform: 'The Block', category: 'macro' },
  { url: 'https://defillama.com/rss', platform: 'DefiLlama', category: 'defi' },
  { url: 'https://beincrypto.com/feed/', platform: 'BeInCrypto', category: 'altcoin' },
  { url: 'https://cryptobriefing.com/feed/', platform: 'CryptoBriefing', category: 'defi' },
  { url: 'https://cryptoslate.com/feed/', platform: 'CryptoSlate', category: 'macro' },
  { url: 'https://www.dlnews.com/arc/outboundfeeds/rss/', platform: 'DL News', category: 'defi' },
]

export async function fetchRSSFeed(
  feed: FeedConfig,
  deps: Pick<FlashNewsFetchDeps, 'log' | 'fetch' | 'now'>
): Promise<FlashNewsItem[]> {
  const doFetch = deps.fetch ?? fetch
  const now = deps.now ?? Date.now
  try {
    const res = await doFetch(
      `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feed.url)}`,
      { signal: AbortSignal.timeout(8000) }
    )
    if (!res.ok) return []
    const data = await res.json()
    if (data.status !== 'ok' || !data.items) return []

    return (
      (data.items as RSSItem[])
        .slice(0, 5)
        .map((item) => {
          const title = (item.title || '').trim()
          const content =
            (item.description || '')
              .replace(/<[^>]*>/g, '')
              .trim()
              .slice(0, 500) || null
          return { item, title, content }
        })
        // Drop non-crypto items (funerals / 世界杯 / 台海 leaking from generic feeds).
        .filter(({ title, content }) => isCryptoRelevant(title, content))
        .map(({ item, title, content }) => {
          const isBreaking = /breaking|urgent|alert/i.test(title)
          const isImportant = /SEC|Fed|ETF|hack|exploit|billion|crash|surge|soar/i.test(title)
          // Content classifier OVERRIDES the source's hardcoded category.
          const category = classifyCategory(title, content, feed.category)

          return {
            title,
            content,
            source: feed.platform,
            source_url: item.link || null,
            category,
            importance: isBreaking
              ? ('breaking' as const)
              : isImportant
                ? ('important' as const)
                : ('normal' as const),
            published_at: item.pubDate || new Date(now()).toISOString(),
          }
        })
    )
  } catch (err) {
    deps.log.warn(`[flash-news-fetch] Failed to fetch ${feed.platform}:`, err)
    return []
  }
}

// Ingest-time multilingual titles (U7-5). Titles arrive in English, so we set
// title_en = original and pre-translate into zh/ja/ko via the free gtx endpoint.
// Best-effort: a failed/timed-out translation leaves that column null and the
// frontend falls back to title_en. gtx has rate limits, so we translate in small
// concurrent batches with a short delay between batches.
const TITLE_TRANSLATE_TARGETS: TranslateTarget[] = ['zh', 'ja', 'ko']

type TranslatedTitles = {
  title_en: string
  title_zh: string | null
  title_ja: string | null
  title_ko: string | null
}

export async function withTranslatedTitles<T extends { title: string }>(
  items: T[],
  deps: Pick<FlashNewsFetchDeps, 'translate' | 'sleep'> = {}
): Promise<(T & TranslatedTitles)[]> {
  const translate = deps.translate ?? translateText
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const CONCURRENCY = 3
  const enriched: (T & TranslatedTitles)[] = []
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY)
    const results = await Promise.all(
      batch.map(async (item) => {
        const [zh, ja, ko] = await Promise.all(
          TITLE_TRANSLATE_TARGETS.map((tl) => translate(item.title, tl, 'en', 4000))
        )
        return {
          ...item,
          title_en: item.title, // English original
          title_zh: zh,
          title_ja: ja,
          title_ko: ko,
        }
      })
    )
    enriched.push(...results)
    if (i + CONCURRENCY < items.length) await sleep(150)
  }
  return enriched
}

/**
 * One fetch-and-store pass. Throws when the insert fails; a feed that fails
 * to load only contributes zero items (logged).
 */
export async function fetchAndStoreFlashNews(
  deps: FlashNewsFetchDeps
): Promise<FlashNewsFetchResult> {
  const { supabase, log } = deps
  const now = deps.now ?? Date.now

  // Fetch all feeds in parallel
  const feedResults = await Promise.allSettled(RSS_FEEDS.map((feed) => fetchRSSFeed(feed, deps)))
  const rejectedFeeds = feedResults.filter((r) => r.status === 'rejected')
  if (rejectedFeeds.length > 0) {
    log.warn(
      `[flash-news-fetch] ${rejectedFeeds.length}/${feedResults.length} feeds failed: ${rejectedFeeds.map((r) => (r as PromiseRejectedResult).reason?.message || String((r as PromiseRejectedResult).reason)).join('; ')}`
    )
  }
  const allItems = feedResults
    .filter((r): r is PromiseFulfilledResult<FlashNewsItem[]> => r.status === 'fulfilled')
    .flatMap((r) => r.value)

  if (allItems.length === 0) {
    return { count: 0, message: 'No items fetched' }
  }

  // Deduplicate by checking existing titles from last 24h
  const since = new Date(now() - 24 * 60 * 60 * 1000).toISOString()
  const { data: existing, error: existingError } = await supabase
    .from('flash_news')
    .select('title')
    .gte('published_at', since)
  if (existingError) {
    // Not fatal: the upsert below still ignores duplicate titles.
    log.warn('[flash-news-fetch] Existing-title lookup failed:', existingError)
  }

  const existingTitles = new Set((existing || []).map((e) => e.title.toLowerCase().trim()))
  const newItems = allItems.filter((item) => !existingTitles.has(item.title.toLowerCase().trim()))

  if (newItems.length === 0) {
    return { count: 0, message: 'All items already exist' }
  }

  // Pre-translate titles (en → zh/ja/ko) before insert. Best-effort — never
  // blocks the insert; a failed translation just leaves that column null.
  const itemsToInsert = await withTranslatedTitles(newItems, deps)

  // Upsert new items
  const { data: inserted, error: insertError } = await supabase
    .from('flash_news')
    .upsert(itemsToInsert, { onConflict: 'title', ignoreDuplicates: true })
    .select('id')

  if (insertError) {
    log.error('[flash-news-fetch] Insert error:', insertError)
    throw new Error(insertError.message)
  }

  log.info(`[flash-news-fetch] Inserted ${inserted?.length || 0} new flash news items`)
  return { count: inserted?.length || 0, total_fetched: allItems.length }
}
