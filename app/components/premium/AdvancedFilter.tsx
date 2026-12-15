'use client'

import { useState, useCallback, useMemo } from 'react'
import { tokens, alpha } from '@/lib/design-tokens'
import { Box, Text } from '../base'
import ProGate from '../ui/ProGate'
import { useLanguage } from '../Providers/LanguageProvider'
import { EXCHANGE_CONFIG } from '@/lib/constants/exchanges'
import { useVisibleLeaderboardSources } from '@/lib/hooks/useVisibleLeaderboardSources'
import type { LeaderboardTimeRange } from '@/lib/data/visible-leaderboard-sources'
import { advancedFilterExchangeOptions } from '../home/exchange-partners'

// Sub-components
import { FilterChipGroup, GradeChipGroup } from './FilterChipGroup'
import { FilterRangeInput, FilterNumberInput } from './FilterRangeInput'
import { SavedFiltersList } from './SavedFiltersList'

// ── Types ──────────────────────────────────────────────────────────────────

export interface FilterConfig {
  category?: string[]
  exchange?: string[]
  roi_min?: number
  roi_max?: number
  drawdown_min?: number
  drawdown_max?: number
  period?: '7D' | '30D' | '90D'
  min_pnl?: number
  min_score?: number
  min_win_rate?: number
  grade?: string
}

export interface SavedFilter {
  id: string
  name: string
  description?: string
  filter_config: FilterConfig
  is_default?: boolean
  use_count?: number
  last_used_at?: string
  created_at?: string
}

interface AdvancedFilterProps {
  currentFilter: FilterConfig
  savedFilters: SavedFilter[]
  onFilterChange: (filter: FilterConfig) => void
  onSaveFilter?: (name: string, description?: string) => Promise<void>
  onLoadFilter: (filter: SavedFilter) => void
  onDeleteFilter: (filterId: string) => Promise<void>
  isPro: boolean
  /** The page's timeframe: the exchange options are the sources published for it. */
  timeRange?: LeaderboardTimeRange
}

// ── Derived constants ──────────────────────────────────────────────────────

/** Name for a filter value whose source is not published right now. */
function exchangeFallbackLabel(value: string): string {
  return (EXCHANGE_CONFIG as Record<string, { name?: string } | undefined>)[value]?.name || value
}

const CATEGORY_KEYS = [
  { value: 'futures', labelKey: 'categoryFutures' as const },
  { value: 'spot', labelKey: 'categorySpot' as const },
  { value: 'web3', labelKey: 'categoryWeb3' as const },
]

// ── Component ──────────────────────────────────────────────────────────────

export default function AdvancedFilter({
  currentFilter,
  savedFilters,
  onFilterChange,
  onLoadFilter,
  onDeleteFilter,
  isPro,
  timeRange = '90D',
}: AdvancedFilterProps) {
  const { t } = useLanguage()
  // R-06 (#1252): the same source list as the home source strip, not a
  // hand-kept constant. A hard-coded list offered sources that are not
  // published (an empty board when picked) and missed newly published ones.
  const { data: visibleSources } = useVisibleLeaderboardSources(timeRange)
  const selectedExchanges = currentFilter.exchange
  const exchangeOptions = useMemo(
    () =>
      advancedFilterExchangeOptions(
        visibleSources ?? [],
        selectedExchanges ?? [],
        t,
        exchangeFallbackLabel
      ),
    [visibleSources, selectedExchanges, t]
  )
  const [isExpanded, setIsExpanded] = useState(true)

  const updateFilter = useCallback(
    (key: keyof FilterConfig, value: unknown) => {
      onFilterChange({ ...currentFilter, [key]: value })
    },
    [currentFilter, onFilterChange]
  )

  const toggleArrayItem = useCallback(
    (key: 'category' | 'exchange', value: string) => {
      const current = currentFilter[key] || []
      const newValue = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value]
      onFilterChange({ ...currentFilter, [key]: newValue.length > 0 ? newValue : undefined })
    },
    [currentFilter, onFilterChange]
  )

  const resetFilter = useCallback(() => {
    onFilterChange({})
  }, [onFilterChange])

  const hasActiveFilters = Object.keys(currentFilter).some((key) => {
    const value = currentFilter[key as keyof FilterConfig]
    if (Array.isArray(value)) return value.length > 0
    return value != null
  })

  // Non-Pro: grade filter only + upgrade prompt
  if (!isPro) {
    return (
      <Box
        style={{
          background: tokens.colors.bg.secondary,
          borderRadius: tokens.radius.xl,
          border: `1px solid ${tokens.colors.border.primary}`,
          overflow: 'hidden',
        }}
      >
        <Box style={{ padding: tokens.spacing[4] }}>
          <GradeChipGroup
            label={t('grade')}
            selectedGrade={currentFilter.grade}
            onSelectGrade={(g) => onFilterChange({ ...currentFilter, grade: g })}
          />
          <ProGate variant="inline" featureKey="unlockAdvancedFilter" />
        </Box>
      </Box>
    )
  }

  return (
    <Box
      style={{
        background: tokens.colors.bg.secondary,
        borderRadius: tokens.radius.xl,
        border: `1px solid ${tokens.colors.border.primary}`,
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <Box
        onClick={() => setIsExpanded(!isExpanded)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: tokens.spacing[4],
          cursor: 'pointer',
          background: hasActiveFilters
            ? `${alpha(tokens.colors.accent.primary, 6)}`
            : 'transparent',
          transition: 'background 0.2s',
        }}
      >
        <Box style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[2] }}>
          <Text size="sm" weight="bold">
            {t('advancedFilter')}
          </Text>
          {hasActiveFilters && (
            <Box
              style={{
                padding: `2px 8px`,
                borderRadius: tokens.radius.full,
                background: tokens.colors.accent.primary,
                color: tokens.colors.white,
                fontSize: 10,
                fontWeight: 'bold',
              }}
            >
              {t('filtered')}
            </Box>
          )}
        </Box>
        <Text size="sm" color="tertiary">
          {isExpanded ? '\u25B2' : '\u25BC'}
        </Text>
      </Box>

      {/* Expanded content */}
      {isExpanded && (
        <Box
          style={{
            padding: tokens.spacing[4],
            borderTop: `1px solid ${tokens.colors.border.primary}`,
          }}
        >
          {/* Saved filters */}
          <SavedFiltersList
            label={t('savedFilters')}
            savedFilters={savedFilters}
            onLoadFilter={onLoadFilter}
            onDeleteFilter={onDeleteFilter}
          />

          {/* Grade */}
          <GradeChipGroup
            label={t('grade')}
            selectedGrade={currentFilter.grade}
            onSelectGrade={(g) => onFilterChange({ ...currentFilter, grade: g })}
          />

          {/* Category */}
          <FilterChipGroup
            label={t('categoryType')}
            items={CATEGORY_KEYS.map((cat) => ({ value: cat.value, label: t(cat.labelKey) }))}
            selected={currentFilter.category}
            onToggle={(v) => toggleArrayItem('category', v)}
          />

          {/* Exchange */}
          <FilterChipGroup
            label={t('exchange')}
            items={exchangeOptions}
            selected={currentFilter.exchange}
            onToggle={(v) => toggleArrayItem('exchange', v)}
            compact
          />

          {/* ROI range */}
          <FilterRangeInput
            label={t('roiRange')}
            minValue={currentFilter.roi_min}
            maxValue={currentFilter.roi_max}
            onMinChange={(v) => updateFilter('roi_min', v)}
            onMaxChange={(v) => updateFilter('roi_max', v)}
            minPlaceholder={t('min')}
            maxPlaceholder={t('max')}
            min={-100}
            max={100000}
          />

          {/* Drawdown range */}
          <FilterRangeInput
            label={t('drawdownRange')}
            minValue={currentFilter.drawdown_min}
            maxValue={currentFilter.drawdown_max}
            onMinChange={(v) => updateFilter('drawdown_min', v)}
            onMaxChange={(v) => updateFilter('drawdown_max', v)}
            minPlaceholder={t('min')}
            maxPlaceholder={t('max')}
            min={0}
            max={100}
          />

          {/* Other thresholds */}
          <Box
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: tokens.spacing[3],
              marginBottom: tokens.spacing[4],
            }}
          >
            <FilterNumberInput
              label={t('minPnl')}
              placeholder={`${t('egExample')} 1000`}
              value={currentFilter.min_pnl}
              onChange={(v) => updateFilter('min_pnl', v)}
            />
            <FilterNumberInput
              label={t('minScore')}
              placeholder={`${t('egExample')} 40`}
              value={currentFilter.min_score}
              onChange={(v) => updateFilter('min_score', v)}
            />
            <FilterNumberInput
              label={t('minWinRate')}
              placeholder={`${t('egExample')} 50`}
              value={currentFilter.min_win_rate}
              onChange={(v) => updateFilter('min_win_rate', v)}
            />
          </Box>

          {/* Action buttons */}
          <Box style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <button
              onClick={resetFilter}
              style={{
                padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
                borderRadius: tokens.radius.md,
                border: `1px solid ${tokens.colors.border.primary}`,
                background: 'transparent',
                color: tokens.colors.text.tertiary,
                cursor: 'pointer',
                fontSize: tokens.typography.fontSize.sm,
              }}
            >
              {t('resetFilter')}
            </button>
          </Box>
        </Box>
      )}
    </Box>
  )
}
