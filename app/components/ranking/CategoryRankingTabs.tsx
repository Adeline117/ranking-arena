'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { tokens } from '@/lib/design-tokens'
import { Box } from '../base'
import { useLanguage } from '../Providers/LanguageProvider'
import { useToast } from '../ui/Toast'
import { PLATFORM_CATEGORY } from '@/lib/types/leaderboard'
import { useTabsA11y } from '@/lib/hooks/useTabsA11y'

export type CategoryType = 'all' | 'futures' | 'spot' | 'web3'

interface CategoryRankingTabsProps {
  currentCategory: CategoryType
  onCategoryChange: (category: CategoryType) => void
  isPro: boolean
  onProRequired?: () => void
  /** Null means no same-cohort count authority; badges must stay hidden. */
  categoryCounts?: {
    all: number | null
    futures: number | null
    spot: number | null
    onchain: number | null
  } | null
  /** False (or absent during a rolling deploy) suppresses unproven badges. */
  categoryCountsAreExact?: boolean
}

// 锁图标
const LockIcon = ({ size = 10 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M19 11H5C3.9 11 3 11.9 3 13V20C3 21.1 3.9 22 5 22H19C20.1 22 21 21.1 21 20V13C21 11.9 20.1 11 19 11Z"
      fill="currentColor"
    />
    <path
      d="M7 11V7C7 4.2 9.2 2 12 2C14.8 2 17 4.2 17 7V11"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
)

export default function CategoryRankingTabs({
  currentCategory,
  onCategoryChange,
  isPro,
  onProRequired,
  categoryCounts,
  categoryCountsAreExact,
}: CategoryRankingTabsProps) {
  const { language: _language, t } = useLanguage()
  const { showToast } = useToast()
  const [hoveredTab, setHoveredTab] = useState<CategoryType | null>(null)
  // #696: on a 390px phone the four tabs overflow; the list scrolls and the
  // clipped edge fades (data-fade-* → mask in critical CSS) so the last tab
  // never looks cut off without a hint.
  const listRef = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState<{ start: boolean; end: boolean }>({ start: false, end: false })
  const updateFade = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const start = el.scrollLeft > 1
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setFade((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
  }, [])
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    updateFade()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(updateFade)
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateFade])
  useEffect(() => {
    // Keep the active tab visible when it starts off-screen (e.g. ?category=web3).
    const el = listRef.current
    const active = el?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!el || !active || el.scrollWidth <= el.clientWidth) return
    const left = active.offsetLeft
    const right = left + active.offsetWidth
    if (left < el.scrollLeft || right > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = Math.max(0, right - el.clientWidth + 16)
    }
    updateFade()
  }, [currentCategory, updateFade])

  const formatCount = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
  const hasDisplayCount = (n: number | null | undefined): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n > 0

  const CATEGORIES: Array<{ value: CategoryType; label: string; count?: number | null }> =
    categoryCountsAreExact === true
      ? [
          { value: 'all', label: t('categoryAll'), count: categoryCounts?.all },
          { value: 'futures', label: t('categoryFutures'), count: categoryCounts?.futures },
          { value: 'spot', label: t('categorySpot'), count: categoryCounts?.spot },
          { value: 'web3', label: t('categoryWeb3'), count: categoryCounts?.onchain },
        ]
      : [
          { value: 'all', label: t('categoryAll') },
          { value: 'futures', label: t('categoryFutures') },
          { value: 'spot', label: t('categorySpot') },
          { value: 'web3', label: t('categoryWeb3') },
        ]

  const handleTabClick = (category: CategoryType) => {
    if (category !== 'all' && !isPro) {
      if (onProRequired) {
        onProRequired()
      } else {
        // 默认提示：如果父组件没有传入 onProRequired
        showToast(t('proRequired'), 'warning')
      }
      return
    }
    onCategoryChange(category)
  }

  // B2 tabs a11y: keyboard nav + roving tabIndex. The results table lives in
  // whichever parent renders this (home RankingSection — core path, no wrapper
  // added there), so sharedPanelId: null omits aria-controls instead of dangling.
  // Arrow-keying onto a Pro-locked tab routes through the same pro-gate as click.
  const tabsA11y = useTabsA11y({
    tabs: CATEGORIES.map((cat) => cat.value),
    active: currentCategory,
    onChange: handleTabClick,
    idPrefix: 'cat-rank',
    sharedPanelId: null,
  })

  return (
    <Box
      {...tabsA11y.getTabListProps()}
      aria-label={t('rankingCategoriesLabel')}
      ref={listRef}
      onScroll={updateFade}
      data-fade-start={fade.start || undefined}
      data-fade-end={fade.end || undefined}
      className="category-tabs swipe-container"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 3,
        background: 'var(--color-bg-tertiary)',
        borderRadius: tokens.radius.lg,
        border: '1px solid var(--color-border-secondary)',
        overflowX: 'auto',
        scrollbarWidth: 'none',
        msOverflowStyle: 'none',
      }}
    >
      {CATEGORIES.map((cat) => {
        const isActive = currentCategory === cat.value
        const isHovered = hoveredTab === cat.value
        const isLocked = cat.value !== 'all' && !isPro

        return (
          <button
            key={cat.value}
            {...tabsA11y.getTabProps(cat.value)}
            aria-disabled={isLocked}
            onClick={() => handleTabClick(cat.value)}
            onMouseEnter={() => setHoveredTab(cat.value)}
            onMouseLeave={() => setHoveredTab(null)}
            className="touch-target-sm"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              // Narrower on phones via --cat-tab-pad (critical CSS, ≤767px).
              padding: 'var(--cat-tab-pad, 6px 12px)',
              // min-height: .category-tabs .touch-target-sm in critical CSS (36px; 44px ≤639px)
              minWidth: 'fit-content',
              whiteSpace: 'nowrap',
              borderRadius: tokens.radius.lg,
              border: 'none',
              background: isActive
                ? 'var(--color-pro-badge-bg)'
                : isHovered && !isLocked
                  ? 'var(--color-bg-secondary)'
                  : 'transparent',
              color: isActive
                ? tokens.colors.white
                : isLocked
                  ? tokens.colors.text.tertiary
                  : 'var(--color-text-secondary)',
              cursor: isLocked ? 'not-allowed' : 'pointer',
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: isActive ? 700 : 500,
              transition: `all ${tokens.transition.base}`,
              boxShadow: isActive ? '0 2px 8px var(--color-pro-badge-shadow)' : 'none',
              flexShrink: 0,
            }}
          >
            <span>{cat.label}</span>
            {hasDisplayCount(cat.count) && (
              <span
                style={{
                  fontSize: 11,
                  background: isActive ? 'rgba(255,255,255,0.2)' : 'var(--color-bg-tertiary)',
                  borderRadius: tokens.radius.full,
                  padding: '1px 6px',
                  fontWeight: 500,
                }}
              >
                {formatCount(cat.count)}
              </span>
            )}
            {isLocked && <LockIcon size={12} />}
          </button>
        )
      })}
    </Box>
  )
}

// CategoryType → TradingCategory 映射
const CATEGORY_TO_TRADING: Record<Exclude<CategoryType, 'all'>, string> = {
  futures: 'futures',
  spot: 'spot',
  web3: 'onchain',
}

// 从 PLATFORM_CATEGORY 构建分类平台集合（唯一真实来源）
const _categoryPlatformSets = (() => {
  const sets: Record<string, Set<string>> = {
    futures: new Set(),
    spot: new Set(),
    onchain: new Set(),
  }
  for (const [platform, cat] of Object.entries(PLATFORM_CATEGORY)) {
    sets[cat]?.add(platform)
  }
  return sets
})()

// 过滤函数 — 使用 PLATFORM_CATEGORY 作为唯一真实来源
export function filterByCategory(source: string, category: CategoryType): boolean {
  if (category === 'all') return true
  const tradingCat = CATEGORY_TO_TRADING[category]
  if (!tradingCat) return true
  return _categoryPlatformSets[tradingCat]?.has(source.toLowerCase()) ?? false
}

// 获取分类的来源列表 — 从 PLATFORM_CATEGORY 动态生成
export function getSourcesForCategory(category: CategoryType): string[] {
  if (category === 'all') return []
  const tradingCat = CATEGORY_TO_TRADING[category]
  if (!tradingCat) return []
  return Array.from(_categoryPlatformSets[tradingCat] ?? [])
}
