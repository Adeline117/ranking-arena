'use client'

/**
 * 统一"我的收藏 / Saved"hub(2026-07-04 #4)。
 *
 * owner 洞察:用户脑中"我收藏的东西"是一个概念,不区分收的是交易员还是帖子;
 * 此前 /watchlist(交易员)与 /favorites(帖子+文件夹)是两个独立顶级入口 = 混淆源。
 * 但两者数据实体不同(trader_watchlist vs bookmark_folders),不能合并数据层。
 * 解法:UI 合一 + 数据分离——一个 hub 页,各 tab 复用现有 client 组件,
 * 底层表/hook/API 原封不动。用户从此只有一个"收藏"目的地。
 *
 * #827:/following(关注的交易员与用户)并入为第四个 tab;未登录时由 hub
 * 统一给出一个登录提示,不再由各 tab 各自渲染不同的登录卡片。
 *
 * #848:第一个 tab 是星标自选(trader_watchlist),与「关注」(follows)是两份
 * 数据,标签改叫「自选交易员」以示区分;提醒功能暂停期间,「提醒」tab 只在
 * 用户仍有历史配置(或直接打开 ?tab=alerts)时出现。
 */

import { useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import TraderAlertsManager from '@/app/components/alerts/TraderAlertsManager'
import { useHasSavedTraderAlerts } from '@/app/components/alerts/useHasSavedTraderAlerts'
import EmptyState from '@/app/components/ui/EmptyState'
import LoadingSkeleton from '@/app/components/ui/LoadingSkeleton'
import { ANALYTICS_EVENTS, trackEvent } from '@/lib/analytics/track'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { TRADER_ALERTS_PUBLISHED } from '@/lib/alerts/trader-alert-publication'
import WatchlistClient from '../watchlist/WatchlistClient'
import FavoritesPageClient from '../favorites/FavoritesPageClient'
import FollowingPageClient from '../following/FollowingPageClient'
import { features } from '@/lib/features'

type SavedTab = 'traders' | 'following' | 'posts' | 'alerts'

const SAVED_TABS: readonly SavedTab[] = ['traders', 'following', 'posts', 'alerts']

function parseSavedTab(value: string | null): SavedTab {
  // Saved posts are social: with the flag off ?tab=posts opens the default tab.
  if (value === 'posts' && !features.social) return 'traders'
  return SAVED_TABS.find((tab) => tab === value) ?? 'traders'
}

/** Login link that returns the viewer to the tab they were looking at. */
export function savedLoginHref(tab: SavedTab): string {
  return `/login?returnUrl=${encodeURIComponent(`/saved?tab=${tab}`)}`
}

export default function SavedHub() {
  const { t } = useLanguage()
  const params = useSearchParams()
  const tab = parseSavedTab(params.get('tab'))
  const { authChecked, loading, userId } = useAuthSession()
  // Until the session bootstrap settles, no tab may mount: a tab that reads
  // `userId === null` during bootstrap (e.g. FollowingPageClient on a direct
  // /saved?tab=following visit) would flash its own sign-in prompt.
  const authPending = !authChecked || loading
  const signedOut = !authPending && !userId

  // Alerts are paused in V1: the tab only earns a slot when there is something
  // left to manage, or when the viewer opened it directly (bell-button link).
  const alertsPaused: boolean = !TRADER_ALERTS_PUBLISHED
  const hasSavedAlerts = useHasSavedTraderAlerts(alertsPaused && !signedOut && tab !== 'alerts')
  const showAlertsTab = !alertsPaused || tab === 'alerts' || hasSavedAlerts

  const TABS: Array<{ id: SavedTab; label: string }> = [
    { id: 'traders', label: t('savedTabTraders') },
    { id: 'following', label: t('following') },
    // Saved posts (bookmark folders) are social: hidden while the flag is off.
    ...(features.social ? [{ id: 'posts' as const, label: t('savedTabPosts') }] : []),
    ...(showAlertsTab ? [{ id: 'alerts' as const, label: t('savedTabAlerts') }] : []),
  ]

  useEffect(() => {
    trackEvent(ANALYTICS_EVENTS.savedView, { tab })
  }, [tab])

  return (
    <div style={{ maxWidth: 1120, margin: '0 auto', padding: `0 ${tokens.spacing[4]}` }}>
      <h1
        style={{
          fontSize: tokens.typography.fontSize['2xl'],
          fontWeight: tokens.typography.fontWeight.bold,
          color: 'var(--color-text-primary)',
          margin: `${tokens.spacing[5]} 0 ${tokens.spacing[1]}`,
        }}
      >
        {t('savedHubTitle')}
      </h1>
      <p
        style={{
          color: 'var(--color-text-secondary)',
          fontSize: tokens.typography.fontSize.sm,
          margin: `0 0 ${tokens.spacing[4]}`,
        }}
      >
        {t('savedHubSubtitle')}
      </p>

      {/* Tab 栏 — 交易员 / 关注 / 帖子 / 提醒。用 Link 切 ?tab,SSR 友好 */}
      <nav
        aria-label={t('savedHubTitle')}
        style={{
          display: 'flex',
          gap: tokens.spacing[2],
          borderBottom: '1px solid var(--color-border-primary)',
          marginBottom: tokens.spacing[4],
        }}
      >
        {TABS.map((tb) => {
          const active = tb.id === tab
          return (
            <Link
              key={tb.id}
              href={`/saved?tab=${tb.id}`}
              scroll={false}
              style={{
                padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                fontSize: tokens.typography.fontSize.sm,
                fontWeight: active
                  ? tokens.typography.fontWeight.bold
                  : tokens.typography.fontWeight.medium,
                color: active ? 'var(--color-brand)' : 'var(--color-text-secondary)',
                borderBottom: active ? '2px solid var(--color-brand)' : '2px solid transparent',
                textDecoration: 'none',
                marginBottom: -1,
              }}
              aria-current={active ? 'page' : undefined}
            >
              {tb.label}
            </Link>
          )
        })}
      </nav>

      {/* 内容 — 复用现成 client,数据层零改动。embedded 抑制各自的整页 chrome
          (100vh 包裹 / PageHeader / Breadcrumb / FAB),只渲染内容,避免堆叠标题。 */}
      {authPending ? (
        <div role="status" aria-busy="true" aria-label={t('loadingSkeleton')}>
          <LoadingSkeleton variant="list" count={5} />
        </div>
      ) : signedOut ? (
        <EmptyState
          variant="card"
          title={t('loginRequired')}
          description={t('savedSignInDesc')}
          action={
            <Link
              href={savedLoginHref(tab)}
              style={{
                display: 'inline-block',
                padding: `${tokens.spacing[2]} ${tokens.spacing[5]}`,
                background: 'var(--color-accent-primary)',
                color: 'var(--color-bg-primary)',
                borderRadius: tokens.radius.md,
                fontWeight: tokens.typography.fontWeight.semibold,
                fontSize: tokens.typography.fontSize.base,
                textDecoration: 'none',
              }}
            >
              {t('login')}
            </Link>
          }
        />
      ) : tab === 'following' ? (
        <FollowingPageClient embedded />
      ) : tab === 'posts' ? (
        <FavoritesPageClient embedded />
      ) : tab === 'alerts' ? (
        <TraderAlertsManager />
      ) : (
        <WatchlistClient embedded />
      )}
    </div>
  )
}
