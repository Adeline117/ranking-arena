'use client'

import { useQuery } from '@tanstack/react-query'
import { STALE_RELAXED } from '@/lib/hooks/cache-presets'
import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import SidebarCard from './SidebarCard'
import { formatTimeAgo } from '@/lib/utils/date'
import { useDeferredKey } from '@/lib/hooks/useDeferredKey'

type NewsItem = {
  id: string
  title: string
  title_zh: string | null
  title_en: string | null
  title_ja?: string | null
  title_ko?: string | null
  source: string
  published_at: string
  category?:
    | 'crypto'
    | 'macro'
    | 'defi'
    | 'regulation'
    | 'market'
    | 'btc_eth'
    | 'altcoin'
    | 'exchange'
  importance?: 'breaking' | 'important' | 'normal'
}

const IMPORTANCE_CONFIG: Record<string, { color: string; label: string; label_en: string }> = {
  breaking: { color: 'var(--color-accent-error)', label: '突发', label_en: 'Breaking' },
  important: { color: 'var(--color-score-below)', label: '重要', label_en: 'Important' },
}

const CATEGORY_CONFIG: Record<string, { color: string; label: string; label_en: string }> = {
  btc_eth: { color: 'var(--color-score-average)', label: 'BTC/ETH', label_en: 'BTC/ETH' },
  altcoin: { color: 'var(--color-chart-blue)', label: '山寨币', label_en: 'Altcoins' },
  defi: { color: 'var(--color-score-great)', label: 'DeFi', label_en: 'DeFi' },
  macro: {
    color: 'var(--color-score-profitability)',
    label: '宏观/监管',
    label_en: 'Macro/Regulation',
  },
  exchange: { color: 'var(--color-score-legendary)', label: '交易所', label_en: 'Exchanges' },
  // Legacy mappings for old data
  crypto: { color: 'var(--color-score-average)', label: 'BTC/ETH', label_en: 'BTC/ETH' },
  regulation: {
    color: 'var(--color-score-profitability)',
    label: '宏观/监管',
    label_en: 'Macro/Regulation',
  },
  market: { color: 'var(--color-chart-blue)', label: '山寨币', label_en: 'Altcoins' },
}

/**
 * "Flash news" whose newest item is older than this is not news: the card is
 * left out instead of showing a lone weeks-old headline (#874).
 */
export const NEWS_FLASH_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

/** True when at least one item was published within the freshness window. */
export function hasFreshNews(items: { published_at: string }[], now: number): boolean {
  return items.some((item) => {
    const publishedAt = Date.parse(item.published_at)
    return Number.isFinite(publishedAt) && now - publishedAt <= NEWS_FLASH_MAX_AGE_MS
  })
}

const fetcher = async (url: string) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

export default function NewsFlash() {
  const { language, t } = useLanguage()

  // Defer query activation until after LCP — prevents simultaneous sidebar fetches from blocking main thread
  const deferredReady = useDeferredKey(true, 1000)

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['flash-news'],
    queryFn: () => fetcher('/api/flash-news?limit=5&sort=published_at'),
    enabled: !!deferredReady,
    refetchOnWindowFocus: false,
    staleTime: STALE_RELAXED,
    refetchInterval: 120000,
    retry: 2,
  })
  const mutate = () => refetch()

  const rawNews: NewsItem[] = data?.data?.news || data?.news || []
  // 去重：按标题去重（防止重复抓取的新闻）
  const news = rawNews.filter((item, idx, arr) => {
    const title = item.title_zh || item.title_en || item.title
    return arr.findIndex((n) => (n.title_zh || n.title_en || n.title) === title) === idx
  })
  const loading = isLoading

  const getTitle = (item: NewsItem) => {
    if (language === 'zh') return item.title_zh || item.title_en || item.title
    if (language === 'ja') return item.title_ja || item.title_en || item.title
    if (language === 'ko') return item.title_ko || item.title_en || item.title
    return item.title_en || item.title
  }

  const getLangBadge = (item: NewsItem): string | null => {
    const title = getTitle(item)
    if (!title) return null
    const cjkChars = (title.match(/[\u4e00-\u9fff]/g) || []).length
    const latinChars = (title.match(/[a-zA-Z]/g) || []).length
    const total = cjkChars + latinChars
    if (total < 4) return null
    const cjkRatio = cjkChars / total
    if (language === 'zh' && cjkRatio < 0.3) return 'EN'
    if (language !== 'zh' && cjkRatio > 0.7) return '\u4E2D'
    return null
  }

  // Nothing recent to show (feed empty or stalled): no card at all, rather
  // than an empty box or a single stale headline.
  if (!loading && !error && !hasFreshNews(news, Date.now())) return null

  return (
    <SidebarCard title={t('sidebarNewsFlash')}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        {loading ? (
          [1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="skeleton"
              style={{
                height: 52,
                marginBottom: tokens.spacing[1],
                borderRadius: tokens.radius.md,
              }}
            />
          ))
        ) : error ? (
          <div
            style={{
              fontSize: tokens.typography.fontSize.sm,
              color: tokens.colors.text.tertiary,
              textAlign: 'center',
              padding: `${tokens.spacing[3]} 0`,
            }}
          >
            <div>{t('sidebarLoadFailed')}</div>
            <button
              onClick={() => mutate()}
              style={{
                marginTop: tokens.spacing[1.5],
                padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
                borderRadius: tokens.radius.sm,
                border: '1px solid var(--glass-border-light)',
                background: 'transparent',
                color: tokens.colors.text.secondary,
                fontSize: tokens.typography.fontSize.xs,
                cursor: 'pointer',
              }}
            >
              {t('retry')}
            </button>
          </div>
        ) : (
          news.map((item, idx) => {
            const impConfig =
              item.importance && item.importance !== 'normal'
                ? IMPORTANCE_CONFIG[item.importance]
                : null
            const catConfig = item.category ? CATEGORY_CONFIG[item.category] : null

            return (
              <div
                key={item.id}
                style={{
                  padding: `${tokens.spacing[2.5]} ${tokens.spacing[1.5]}`,
                  borderBottom:
                    idx < news.length - 1 ? `1px solid ${tokens.colors.border.primary}` : 'none',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    gap: tokens.spacing[1.5],
                    marginBottom: tokens.spacing[1],
                    flexWrap: 'wrap',
                    alignItems: 'center',
                  }}
                >
                  {impConfig && (
                    <span
                      style={{
                        fontSize: tokens.typography.fontSize.xs,
                        fontWeight: tokens.typography.fontWeight.bold,
                        color: 'var(--color-on-score)',
                        background: impConfig.color,
                        padding: `1px ${tokens.spacing[1.5]}`,
                        borderRadius: tokens.radius.sm,
                        lineHeight: '16px',
                      }}
                    >
                      {t(`newsFlash_imp_${item.importance}`)}
                    </span>
                  )}
                  {catConfig && (
                    <span
                      style={{
                        fontSize: tokens.typography.fontSize.xs,
                        fontWeight: tokens.typography.fontWeight.semibold,
                        // #1654: the bare category colour on its own 8% tint is
                        // 3.39:1 for chart-blue in the light theme; mixing in
                        // body colour clears AA for every category in both themes.
                        color: `color-mix(in srgb, ${catConfig.color} 70%, ${tokens.colors.text.primary})`,
                        background: `${alpha(catConfig.color, 8)}`,
                        padding: `1px ${tokens.spacing[1.5]}`,
                        borderRadius: tokens.radius.sm,
                        lineHeight: '16px',
                      }}
                    >
                      {t(`newsFlash_cat_${item.category}`)}
                    </span>
                  )}
                </div>
                <p
                  style={{
                    fontSize: tokens.typography.fontSize.sm,
                    color: tokens.colors.text.primary,
                    lineHeight: tokens.typography.lineHeight.snug,
                    marginBottom: tokens.spacing[1],
                    userSelect: 'text',
                  }}
                >
                  {getTitle(item)}
                  {(() => {
                    const badge = getLangBadge(item)
                    if (!badge) return null
                    return (
                      <span
                        style={{
                          fontSize: 10,
                          fontWeight: tokens.typography.fontWeight.bold,
                          color: tokens.colors.text.tertiary,
                          background: 'var(--glass-bg-medium)',
                          padding: `1px ${tokens.spacing[1]}`,
                          borderRadius: tokens.radius.sm,
                          marginLeft: 4,
                          verticalAlign: 'middle',
                          lineHeight: '14px',
                          display: 'inline-block',
                        }}
                      >
                        {badge}
                      </span>
                    )
                  })()}
                </p>
                <div
                  style={{
                    display: 'flex',
                    gap: tokens.spacing[2],
                    fontSize: tokens.typography.fontSize.xs,
                    color: tokens.colors.text.secondary,
                  }}
                >
                  <span>{item.source}</span>
                  <span>{formatTimeAgo(item.published_at, language)}</span>
                </div>
              </div>
            )
          })
        )}
      </div>
    </SidebarCard>
  )
}
