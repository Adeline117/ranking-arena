'use client'

import { formatROI, formatScoreWhole } from '@/lib/utils/format'
import { useEffect, useState, useMemo, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { tokens, alpha } from '@/lib/design-tokens'
import Breadcrumb from '@/app/components/ui/Breadcrumb'
import PageHeader from '@/app/components/ui/PageHeader'
import { Box, Text } from '@/app/components/base'
import { ListSkeleton } from '@/app/components/ui/Skeleton'
import EmptyState from '@/app/components/ui/EmptyState'
import ErrorState from '@/app/components/ui/ErrorState'
import Avatar from '@/app/components/ui/Avatar'
import { useToast } from '@/app/components/ui/Toast'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import RankingVisibilityNote from '@/app/components/trader/RankingVisibilityNote'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import PullToRefreshWrapper from '@/app/components/ui/PullToRefreshWrapper'
import { getCsrfHeaders } from '@/lib/api/client'
import { logger } from '@/lib/logger'
import { trackInteraction } from '@/lib/tracking'
import { features } from '@/lib/features'
import { traderCountLabel } from '@/lib/utils/trader-count'
import {
  followItemHref,
  followItemName,
  followItemIdentity,
  removeFollowItemByIdentity,
  restoreFollowItem,
} from './identity'
import { compareAcrossRankBoards, rankBoardOfRow } from '@/lib/rankings/rank-board'

// 平台配置
const sourceConfig: Record<string, { label: string; labelEn: string; color: string }> = {
  binance_futures: {
    label: 'Binance 合约',
    labelEn: 'Binance Futures',
    color: 'var(--color-chart-amber)',
  },
  binance_spot: {
    label: 'Binance 现货',
    labelEn: 'Binance Spot',
    color: 'var(--color-chart-amber)',
  },
  binance_web3: {
    label: 'Binance 链上',
    labelEn: 'Binance Web3',
    color: 'var(--color-chart-amber)',
  },
  bybit: { label: 'Bybit 合约', labelEn: 'Bybit Futures', color: 'var(--color-chart-orange)' },
  bitget_futures: {
    label: 'Bitget 合约',
    labelEn: 'Bitget Futures',
    color: 'var(--color-accent-success)',
  },
  bitget_spot: {
    label: 'Bitget 现货',
    labelEn: 'Bitget Spot',
    color: 'var(--color-accent-success)',
  },
  okx_web3: { label: 'OKX 链上', labelEn: 'OKX Web3', color: 'var(--color-text-primary)' },
  kucoin: { label: 'KuCoin 合约', labelEn: 'KuCoin Futures', color: 'var(--color-chart-teal)' },
  mexc: { label: 'MEXC 合约', labelEn: 'MEXC Futures', color: 'var(--color-chart-indigo)' },
  coinex: { label: 'CoinEx 合约', labelEn: 'CoinEx Futures', color: 'var(--color-chart-blue)' },
  gmx: { label: 'GMX 链上', labelEn: 'GMX DeFi', color: 'var(--color-chart-blue)' },
}

const getSourceDisplayName = (source: string, lang: string) =>
  // Only zh shows the Chinese label; en/ja/ko fall back to the English label
  // (previously ja/ko leaked the Chinese "合约/现货/链上" text).
  lang === 'zh' ? sourceConfig[source]?.label || source : sourceConfig[source]?.labelEn || source

const getSourceColor = (source: string) =>
  sourceConfig[source]?.color || 'var(--color-text-secondary)'

// 统一的关注项类型
type FollowItem = {
  id: string
  identity_key: string
  handle: string
  type: 'trader' | 'user'
  avatar_url?: string
  bio?: string
  roi?: number | null
  pnl?: number | null
  win_rate?: number | null
  followers?: number | null
  source?: string | null
  platform?: string
  arena_score?: number | null
  /** Rank board of arena_score (#728); null = publication not split. */
  rank_board?: string | null
  /** Why rank-derived fields are empty; null when the account is ranked. */
  ranking_visibility_reason?: string | null
  followed_at?: string
}

type SortMode = 'recent' | 'roi' | 'score'

function isFiniteMetric(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function compareMetricDesc(
  left: number | null | undefined,
  right: number | null | undefined
): number {
  const leftKnown = isFiniteMetric(left)
  const rightKnown = isFiniteMetric(right)
  if (leftKnown && rightKnown) return right - left
  if (leftKnown) return -1
  if (rightKnown) return 1
  return 0
}

// ============================================
// 统计卡片组件
// ============================================

function StatCard({
  label,
  value,
  color,
  subText,
}: {
  label: string
  value: string
  color?: string
  subText?: string
}) {
  return (
    <Box
      style={{
        flex: '1 1 140px',
        padding: tokens.spacing[3],
        background: tokens.colors.bg.secondary,
        borderRadius: tokens.radius.lg,
        minWidth: 0,
      }}
    >
      <Text size="xs" color="tertiary" style={{ marginBottom: 4 }}>
        {label}
      </Text>
      <Text size="lg" weight="bold" style={{ color: color || tokens.colors.text.primary }}>
        {value}
      </Text>
      {subText && (
        <Text size="xs" color="tertiary" style={{ marginTop: 2 }}>
          {subText}
        </Text>
      )}
    </Box>
  )
}

// ============================================
// 排序按钮组件
// ============================================

function SortButton({
  label,
  active,
  onClick,
}: {
  label: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: `${tokens.spacing[1]} ${tokens.spacing[3]}`,
        borderRadius: tokens.radius.full,
        border: 'none',
        cursor: 'pointer',
        fontSize: tokens.typography.fontSize.xs,
        fontWeight: active ? 600 : 400,
        background: active ? alpha(tokens.colors.accent.brand, 13) : 'transparent',
        color: active ? tokens.colors.accent.brand : tokens.colors.text.secondary,
        transition: `all ${tokens.transition.base}`,
      }}
    >
      {label}
    </button>
  )
}

// ============================================
// ROI 显示组件（带变化趋势）
// ============================================

function RoiDisplay({ value, label }: { value?: number | null; label?: string }) {
  if (!isFiniteMetric(value)) return null
  const isPositive = value >= 0
  return (
    <Box style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {label && (
        <Text size="xs" color="tertiary">
          {label}:
        </Text>
      )}
      <Text
        size="xs"
        weight="semibold"
        style={{
          color: isPositive ? tokens.colors.accent.success : tokens.colors.accent.error,
        }}
      >
        {formatROI(value)}
      </Text>
    </Box>
  )
}

// ============================================
// 主组件
// ============================================

export default function FollowingPageClient({ embedded = false }: { embedded?: boolean } = {}) {
  const router = useRouter()
  const { showToast } = useToast()
  const { language, t } = useLanguage()
  const { userId, getAuthHeadersAsync } = useAuthSession()
  const [items, setItems] = useState<FollowItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [sortMode, setSortMode] = useState<SortMode>('recent')
  const [unfollowingId, setUnfollowingId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const PAGE_SIZE = 50
  const offsetRef = useRef(0)
  const failedRequestRef = useRef({ offset: 0, append: false })

  // Inline unfollow with optimistic UI
  const handleUnfollow = useCallback(
    async (item: FollowItem, e: React.MouseEvent) => {
      e.stopPropagation()
      if (unfollowingId) return
      const itemIdentity = followItemIdentity(item)
      setUnfollowingId(itemIdentity)

      // Optimistic removal; remember where the item sat so a failure can put
      // just that item back without discarding a refetch that landed meanwhile.
      const originalIndex = items.findIndex(
        (existing) => followItemIdentity(existing) === itemIdentity
      )
      setItems((prev) => removeFollowItemByIdentity(prev, item))
      const rollback = () => setItems((prev) => restoreFollowItem(prev, item, originalIndex))

      try {
        const authHeaders = await getAuthHeadersAsync()
        const csrfHeaders = getCsrfHeaders()
        // Use different API endpoint for traders vs users
        const url = item.type === 'user' ? '/api/users/follow' : '/api/follow'
        const reqBody =
          item.type === 'user'
            ? { followingId: item.id, action: 'unfollow' }
            : { traderId: item.id, source: item.source ?? null, action: 'unfollow' }

        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders, ...csrfHeaders },
          body: JSON.stringify(reqBody),
        })

        if (!response.ok) {
          rollback()
          showToast(t('operationFailed'), 'error')
        } else {
          showToast(t('followingUnfollowed'), 'success')
        }
      } catch {
        rollback()
        showToast(t('operationFailed'), 'error')
      } finally {
        setUnfollowingId(null)
      }
    },
    [items, unfollowingId, getAuthHeadersAsync, showToast, t]
  )

  // userId now comes from useAuthSession directly

  const fetchingRef = useRef(false)
  const fetchFollowing = useCallback(
    async (offset: number, append: boolean) => {
      if (!userId || fetchingRef.current) return
      fetchingRef.current = true
      try {
        // /api/following 是 Bearer-only 鉴权（getAuthUser 只读 Authorization 头，
        // 无 cookie 回退）—— 必须显式带上 auth 头，否则登录用户也 401、关注列表空。
        const authHeaders = await getAuthHeadersAsync()
        const response = await fetch(
          `/api/following?userId=${userId}&limit=${PAGE_SIZE}&offset=${offset}`,
          { headers: authHeaders }
        )
        const data = await response.json()

        if (!response.ok) {
          logger.error('Error fetching following:', data.error)
          failedRequestRef.current = { offset, append }
          setLoadError(t('loadFollowingFailed'))
          showToast(t('loadFollowingFailed'), 'error')
          return
        }

        const newItems: FollowItem[] = data.items || []
        if (append) {
          setItems((prev) => [...prev, ...newItems])
        } else {
          setItems(newItems)
        }
        offsetRef.current = offset + newItems.length
        setHasMore(data.hasMore === true)
        setLoadError(null)
      } catch (error) {
        logger.error('Error loading following:', error)
        failedRequestRef.current = { offset, append }
        setLoadError(t('loadFollowingFailed'))
        showToast(t('loadFollowingFailed'), 'error')
      } finally {
        fetchingRef.current = false
      }
    },
    [userId, showToast, t, getAuthHeadersAsync]
  )

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    await fetchFollowing(offsetRef.current, true)
    setLoadingMore(false)
  }, [loadingMore, hasMore, fetchFollowing])

  const retryFollowing = useCallback(async () => {
    const { offset, append } = failedRequestRef.current
    const showFullPageLoading = !append && items.length === 0

    if (showFullPageLoading) setLoading(true)
    if (append) setLoadingMore(true)
    await fetchFollowing(offset, append)
    if (showFullPageLoading) setLoading(false)
    if (append) setLoadingMore(false)
  }, [fetchFollowing, items.length])

  useEffect(() => {
    if (!userId) {
      setLoading(false)
      return
    }

    const load = async () => {
      setLoading(true)
      offsetRef.current = 0
      await fetchFollowing(0, false)
      setLoading(false)
    }

    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchFollowing excluded to avoid refetch loop on callback identity change
  }, [userId])

  // Filter out user follows when social is off
  const visibleItems = useMemo(
    () => (features.social ? items : items.filter((i) => i.type === 'trader')),
    [items]
  )

  // 可用平台列表
  const availablePlatforms = useMemo(() => {
    const platforms = new Set<string>()
    visibleItems.forEach((i) => {
      if (i.source) platforms.add(i.source)
    })
    return Array.from(platforms).sort()
  }, [visibleItems])

  // 排序后的列表
  const sortedItems = useMemo(() => {
    let filtered = [...visibleItems]
    // 搜索筛选
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase()
      filtered = filtered.filter((i) => (i.handle || '').toLowerCase().includes(q))
    }
    // 平台筛选 (ignore 'user' filter when social is off)
    if (platformFilter !== 'all' && !(platformFilter === 'user' && !features.social)) {
      filtered = filtered.filter(
        (i) => i.source === platformFilter || (platformFilter === 'user' && i.type === 'user')
      )
    }
    const sorted = filtered
    switch (sortMode) {
      case 'roi':
        sorted.sort((a, b) => compareMetricDesc(a.roi, b.roi))
        break
      case 'score':
        // Scores of two rank boards are not comparable (#728): the dollar
        // board first, then USDx, each by score.
        sorted.sort((a, b) =>
          compareAcrossRankBoards(a, b, rankBoardOfRow, (x, y) =>
            compareMetricDesc(x.arena_score, y.arena_score)
          )
        )
        break
      case 'recent':
      default:
        sorted.sort((a, b) => {
          const timeA = a.followed_at ? new Date(a.followed_at).getTime() : 0
          const timeB = b.followed_at ? new Date(b.followed_at).getTime() : 0
          return timeB - timeA
        })
        break
    }
    return sorted
  }, [visibleItems, sortMode, searchQuery, platformFilter])

  // 汇总统计（基于筛选后的列表，与显示一致）
  const stats = useMemo(() => {
    const traders = sortedItems.filter((i) => i.type === 'trader')
    const users = sortedItems.filter((i) => i.type === 'user')

    if (traders.length === 0) {
      return {
        traderCount: 0,
        userCount: users.length,
        avgRoi: null as number | null,
        bestPerformer: null as FollowItem | null,
        worstPerformer: null as FollowItem | null,
      }
    }

    const tradersWithRoi = traders.filter((trader): trader is FollowItem & { roi: number } =>
      isFiniteMetric(trader.roi)
    )
    const avgRoi =
      tradersWithRoi.length > 0
        ? tradersWithRoi.reduce((sum, trader) => sum + trader.roi, 0) / tradersWithRoi.length
        : null

    const sortedByRoi = [...tradersWithRoi].sort((a, b) => b.roi - a.roi)
    const bestPerformer = sortedByRoi[0] ?? null
    const worstPerformer = sortedByRoi[sortedByRoi.length - 1] ?? null

    return {
      traderCount: traders.length,
      userCount: users.length,
      avgRoi,
      bestPerformer,
      worstPerformer,
    }
  }, [sortedItems])

  const handleItemClick = (item: FollowItem) => {
    trackInteraction({ action: 'click', target_type: item.type, target_id: item.id })
    const href = followItemHref(item)
    if (href) router.push(href)
  }

  // 未登录
  if (!userId && !loading) {
    return (
      <Box
        style={{
          minHeight: '100vh',
          background: tokens.colors.bg.primary,
          color: tokens.colors.text.primary,
        }}
      >
        <Box style={{ maxWidth: 1200, margin: '0 auto', padding: tokens.spacing[6] }}>
          <Text as="h1" size="lg" weight="bold" style={{ marginBottom: tokens.spacing[4] }}>
            {t('myFollowing')}
          </Text>
          <EmptyState
            title={t('loginRequired')}
            description={t('loginToFollow')}
            action={
              <Box
                style={{
                  display: 'flex',
                  gap: tokens.spacing[3],
                  justifyContent: 'center',
                  flexWrap: 'wrap',
                }}
              >
                <Link
                  href={`/login?returnUrl=${encodeURIComponent('/saved?tab=following')}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 44,
                    padding: '10px 24px',
                    background: tokens.colors.accent.brand,
                    color: tokens.colors.white,
                    borderRadius: tokens.radius.md,
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: 14,
                  }}
                >
                  {t('goToLogin')}
                </Link>
                <Link
                  href="/"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 44,
                    padding: '10px 24px',
                    background: tokens.colors.bg.tertiary,
                    color: tokens.colors.text.primary,
                    borderRadius: tokens.radius.md,
                    textDecoration: 'none',
                    fontWeight: 600,
                    fontSize: 14,
                  }}
                >
                  {t('goToRankings')}
                </Link>
              </Box>
            }
          />
        </Box>
      </Box>
    )
  }

  // Embedded in the /saved hub (#827): the hub renders the h1 + tab bar, so
  // drop this page's own 100vh wrapper, breadcrumb and title.
  return (
    <Box
      style={
        embedded
          ? { color: tokens.colors.text.primary }
          : {
              minHeight: '100vh',
              background: tokens.colors.bg.primary,
              color: tokens.colors.text.primary,
            }
      }
    >
      <PullToRefreshWrapper
        onRefresh={async () => {
          await fetchFollowing(0, false)
        }}
      >
        <Box
          className="has-mobile-nav"
          style={{
            maxWidth: 1200,
            margin: '0 auto',
            padding: embedded ? 0 : tokens.spacing[6],
            paddingBottom: embedded ? 60 : 100,
          }}
        >
          {!embedded && <Breadcrumb items={[{ label: t('myFollowing') }]} />}
          {/* 页面标题 */}
          {!embedded && <PageHeader title={t('myFollowing')} compact />}

          {loading ? (
            <ListSkeleton count={5} gap={12} />
          ) : loadError && visibleItems.length === 0 ? (
            <ErrorState title={loadError} retry={retryFollowing} variant="compact" />
          ) : visibleItems.length === 0 ? (
            <EmptyState
              icon={
                <svg
                  width="28"
                  height="28"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                  <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              }
              title={t('noFollowing')}
              description={t('noFollowingCta')}
              action={
                <Link
                  href="/"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 44,
                    padding: '10px 24px',
                    background: tokens.colors.accent.brand,
                    color: tokens.colors.white,
                    borderRadius: tokens.radius.md,
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: 14,
                  }}
                >
                  {t('goToRankings')}
                </Link>
              }
            />
          ) : (
            <>
              {loadError && (
                <ErrorState title={loadError} retry={retryFollowing} variant="compact" />
              )}

              {/* ============= 汇总统计卡片 ============= */}
              <Box
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: tokens.spacing[3],
                  marginBottom: tokens.spacing[5],
                  animation: 'fadeIn 0.3s ease-out',
                }}
              >
                <StatCard
                  label={t('totalFollowing')}
                  value={`${stats.traderCount + stats.userCount}`}
                  subText={
                    features.social
                      ? `${stats.traderCount} ${traderCountLabel(stats.traderCount, t)} · ${stats.userCount} ${t('users')}`
                      : `${stats.traderCount} ${traderCountLabel(stats.traderCount, t)}`
                  }
                />
                <StatCard
                  label={t('avgRoi')}
                  value={formatROI(stats.avgRoi)}
                  color={
                    stats.avgRoi == null
                      ? undefined
                      : stats.avgRoi >= 0
                        ? tokens.colors.accent.success
                        : tokens.colors.accent.error
                  }
                />
                <StatCard
                  label={t('bestPerformer')}
                  value={formatROI(stats.bestPerformer?.roi)}
                  color={stats.bestPerformer ? tokens.colors.accent.success : undefined}
                  subText={stats.bestPerformer?.handle}
                />
                <StatCard
                  label={t('worstPerformer')}
                  value={formatROI(stats.worstPerformer?.roi)}
                  color={stats.worstPerformer ? tokens.colors.accent.error : undefined}
                  subText={stats.worstPerformer?.handle}
                />
              </Box>

              {/* ============= 搜索 + 平台筛选 ============= */}
              <Box
                style={{
                  display: 'flex',
                  gap: tokens.spacing[3],
                  marginBottom: tokens.spacing[3],
                  flexWrap: 'wrap',
                }}
              >
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('followingSearchPlaceholder')}
                  style={{
                    flex: '1 1 200px',
                    padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                    borderRadius: tokens.radius.lg,
                    border: `1px solid ${tokens.colors.border.primary}`,
                    background: tokens.colors.bg.secondary,
                    color: tokens.colors.text.primary,
                    fontSize: tokens.typography.fontSize.sm,
                    outline: 'none',
                    minHeight: 40,
                  }}
                />
                <select
                  value={platformFilter}
                  onChange={(e) => setPlatformFilter(e.target.value)}
                  style={{
                    padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                    borderRadius: tokens.radius.lg,
                    border: `1px solid ${tokens.colors.border.primary}`,
                    background: tokens.colors.bg.secondary,
                    color: tokens.colors.text.primary,
                    fontSize: tokens.typography.fontSize.sm,
                    cursor: 'pointer',
                    minHeight: 40,
                  }}
                >
                  <option value="all">{t('followingAllPlatforms')}</option>
                  {features.social && <option value="user">{t('users')}</option>}
                  {availablePlatforms.map((p) => (
                    <option key={p} value={p}>
                      {getSourceDisplayName(p, language)}
                    </option>
                  ))}
                </select>
              </Box>

              {/* ============= 排序控制 ============= */}
              <Box
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: tokens.spacing[1],
                  marginBottom: tokens.spacing[3],
                  padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.full,
                  width: 'fit-content',
                }}
              >
                <SortButton
                  label={t('sortByRecent')}
                  active={sortMode === 'recent'}
                  onClick={() => setSortMode('recent')}
                />
                <SortButton
                  label={t('sortByRoi')}
                  active={sortMode === 'roi'}
                  onClick={() => setSortMode('roi')}
                />
                <SortButton
                  label={t('sortByScore')}
                  active={sortMode === 'score'}
                  onClick={() => setSortMode('score')}
                />
              </Box>

              {/* ============= 关注列表 ============= */}
              <Box
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: tokens.spacing[2],
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.lg,
                  padding: tokens.spacing[2],
                  animation: 'fadeIn 0.3s ease-out',
                }}
              >
                {sortedItems.map((item) => (
                  <Box
                    key={followItemIdentity(item)}
                    onClick={() => handleItemClick(item)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: tokens.spacing[3],
                      padding: tokens.spacing[3],
                      borderRadius: tokens.radius.md,
                      cursor: followItemHref(item) ? 'pointer' : 'default',
                      transition: `background ${tokens.transition.base}`,
                      background: 'transparent',
                    }}
                    className="hover-bg-tertiary"
                  >
                    {/* 头像 */}
                    <Avatar
                      userId={item.id}
                      name={followItemName(item)}
                      avatarUrl={item.avatar_url}
                      size={48}
                      style={{ flexShrink: 0 }}
                    />

                    {/* 信息区域 */}
                    <Box style={{ flex: 1, minWidth: 0 }}>
                      <Box
                        style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[2] }}
                      >
                        <Text
                          size="sm"
                          weight="semibold"
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {followItemName(item)}
                        </Text>
                        {/* 类型标签 */}
                        <span
                          style={{
                            fontSize: 10,
                            padding: '2px 6px',
                            borderRadius: tokens.radius.sm,
                            background:
                              item.type === 'trader'
                                ? getSourceColor(item.platform || item.source || 'legacy') + '20'
                                : alpha(tokens.colors.accent.brand, 13),
                            color:
                              item.type === 'trader'
                                ? getSourceColor(item.platform || item.source || 'legacy')
                                : tokens.colors.accent.brand,
                            fontWeight: 500,
                          }}
                        >
                          {item.type === 'trader'
                            ? item.platform || item.source
                              ? getSourceDisplayName(item.platform || item.source || '', language)
                              : 'Legacy follow'
                            : t('followingUserType')}
                        </span>
                      </Box>

                      {/* 交易员：ROI + Arena Score 行 */}
                      {item.type === 'trader' ? (
                        <Box
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: tokens.spacing[3],
                            marginTop: 4,
                            flexWrap: 'wrap',
                          }}
                        >
                          <RoiDisplay value={item.roi} label="ROI" />
                          <RankingVisibilityNote reason={item.ranking_visibility_reason} />
                          {isFiniteMetric(item.arena_score) && (
                            <Text size="xs" color="tertiary">
                              Score:{' '}
                              <span style={{ color: tokens.colors.accent.brand, fontWeight: 500 }}>
                                {item.arena_score.toFixed(1)}
                              </span>
                            </Text>
                          )}
                          {isFiniteMetric(item.win_rate) && (
                            <Text size="xs" color="tertiary">
                              {t('winRate')}: {item.win_rate.toFixed(1)}%
                            </Text>
                          )}
                          {isFiniteMetric(item.followers) && (
                            <Text size="xs" color="tertiary">
                              {/* `followers` is Arena's own follow count (applyArenaFollowers),
                                  not the exchange copier count. */}
                              {t('arenaFollowers')}: {item.followers.toLocaleString('en-US')}
                            </Text>
                          )}
                        </Box>
                      ) : item.bio ? (
                        <Text
                          size="xs"
                          color="tertiary"
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            marginTop: 4,
                          }}
                        >
                          {item.bio}
                        </Text>
                      ) : null}
                    </Box>

                    {/* 右侧：Arena Score + 取消关注 + 箭头 */}
                    <Box
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: tokens.spacing[2],
                        flexShrink: 0,
                      }}
                    >
                      {item.type === 'trader' && isFiniteMetric(item.arena_score) && (
                        <Box
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
                            background: alpha(tokens.colors.accent.brand, 6),
                            borderRadius: tokens.radius.md,
                            minWidth: 50,
                          }}
                        >
                          <Text size="xs" color="tertiary" style={{ fontSize: 10, lineHeight: 1 }}>
                            Score
                          </Text>
                          <Text
                            size="sm"
                            weight="bold"
                            style={{ color: tokens.colors.accent.brand }}
                          >
                            {formatScoreWhole(item.arena_score)}
                          </Text>
                        </Box>
                      )}
                      <button
                        onClick={(e) => handleUnfollow(item, e)}
                        disabled={unfollowingId === followItemIdentity(item)}
                        title={t('followingUnfollowTitle')}
                        style={{
                          padding: `${tokens.spacing[1]} ${tokens.spacing[2]}`,
                          borderRadius: tokens.radius.md,
                          border: `1px solid ${tokens.colors.border.primary}`,
                          background: 'transparent',
                          color: tokens.colors.text.tertiary,
                          fontSize: tokens.typography.fontSize.xs,
                          cursor:
                            unfollowingId === followItemIdentity(item) ? 'not-allowed' : 'pointer',
                          opacity: unfollowingId === followItemIdentity(item) ? 0.5 : 1,
                          transition: `all ${tokens.transition.base}`,
                          whiteSpace: 'nowrap',
                        }}
                        className="hover-unfollow"
                      >
                        {unfollowingId === followItemIdentity(item)
                          ? t('followingUnfollowing')
                          : t('followingUnfollowTitle')}
                      </button>
                      <Box style={{ color: tokens.colors.text.tertiary }}>
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <polyline points="9 18 15 12 9 6"></polyline>
                        </svg>
                      </Box>
                    </Box>
                  </Box>
                ))}
              </Box>

              {/* ============= 加载更多 ============= */}
              {hasMore && (
                <Box
                  style={{ display: 'flex', justifyContent: 'center', padding: tokens.spacing[4] }}
                >
                  <button
                    onClick={loadMore}
                    disabled={loadingMore}
                    style={{
                      padding: `${tokens.spacing[2]} ${tokens.spacing[5]}`,
                      borderRadius: tokens.radius.lg,
                      border: `1px solid ${tokens.colors.border.primary}`,
                      background: tokens.colors.bg.secondary,
                      color: tokens.colors.text.primary,
                      fontSize: tokens.typography.fontSize.sm,
                      cursor: loadingMore ? 'not-allowed' : 'pointer',
                      opacity: loadingMore ? 0.6 : 1,
                    }}
                  >
                    {loadingMore ? t('loading') : t('loadMore')}
                  </button>
                </Box>
              )}

              {/* ============= 发现更多交易员 ============= */}
              <Box
                style={{
                  marginTop: tokens.spacing[6],
                  padding: tokens.spacing[5],
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.lg,
                  textAlign: 'center',
                }}
              >
                <Text size="base" weight="semibold" style={{ marginBottom: tokens.spacing[2] }}>
                  {t('followingDiscoverTitle')}
                </Text>
                <Text size="sm" color="tertiary" style={{ marginBottom: tokens.spacing[4] }}>
                  {t('followingDiscoverDesc')}
                </Text>
                <Link
                  href="/"
                  style={{
                    display: 'inline-block',
                    padding: `${tokens.spacing[2]} ${tokens.spacing[5]}`,
                    borderRadius: tokens.radius.lg,
                    background: tokens.colors.accent.brand,
                    color: tokens.colors.white,
                    textDecoration: 'none',
                    fontWeight: 600,
                    fontSize: tokens.typography.fontSize.sm,
                    transition: `opacity ${tokens.transition.base}`,
                  }}
                >
                  {t('followingViewRankings')}
                </Link>
              </Box>
            </>
          )}
        </Box>
      </PullToRefreshWrapper>
    </Box>
  )
}
