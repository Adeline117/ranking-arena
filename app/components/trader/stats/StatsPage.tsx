'use client'

import { useState, useEffect } from 'react'
import { tokens } from '@/lib/design-tokens'
import { Box } from '../../base'
import ProGate from '../../ui/ProGate'
import { useLanguage } from '../../Providers/LanguageProvider'
import { TradingSection } from './components/TradingSection'
import HistoryCompletenessNotice from '../serving/HistoryCompletenessNotice'
import type { HistoryCompleteness } from '@/lib/data/serving/types'

interface PositionHistoryItem {
  symbol: string
  direction: string
  positionType: string
  marginMode: string
  openTime: string
  closeTime: string
  entryPrice: number
  exitPrice: number
  maxPositionSize: number
  closedSize: number
  pnlUsd: number
  pnlPct: number
  status: string
}

interface ExtendedStatsPageProps {
  positionHistory?: PositionHistoryItem[]
  historyCompleteness?: HistoryCompleteness | null
  isPro?: boolean
  onUnlock?: () => void
}

export default function StatsPage({
  positionHistory = [],
  historyCompleteness = null,
  isPro = true,
  onUnlock: _onUnlock, // ProGate handles the upgrade CTA itself
}: ExtendedStatsPageProps) {
  const { t, language: _language } = useLanguage()
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  // UF10: Skeleton placeholder while chart is loading
  if (!mounted) {
    return (
      <Box style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacing[6] }}>
        {/* Trading section skeleton */}
        <Box
          style={{
            height: 300,
            borderRadius: tokens.radius.xl,
            background: `linear-gradient(90deg, ${tokens.colors.bg.secondary} 25%, ${tokens.colors.bg.tertiary} 50%, ${tokens.colors.bg.secondary} 75%)`,
            backgroundSize: '200% 100%',
            animation: 'statsSkeletonPulse 1.5s ease-in-out infinite',
          }}
        />
        {/* statsSkeletonPulse keyframes moved to globals.css (#26) */}
      </Box>
    )
  }

  const statsContent = (
    <Box>
      {/* Trading Section - 没数据时自动隐藏 */}
      <TradingSection positionHistory={positionHistory} t={t} delay={0.2} />
    </Box>
  )

  return (
    <Box
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: tokens.spacing[6],
        opacity: mounted ? 1 : 0,
        transform: mounted ? 'translateY(0)' : 'translateY(20px)',
        transition: 'all 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
      }}
    >
      <HistoryCompletenessNotice completeness={historyCompleteness} />

      {/* Pro gate — blurred preview + unified upsell card (Wave-3 ProGate) */}
      {isPro ? (
        statsContent
      ) : (
        <ProGate variant="blur" featureKey="upgradeProStatsDesc">
          {statsContent}
        </ProGate>
      )}

      {/* stats-two-col / trading-grid responsive rules moved to globals.css (#26) */}
    </Box>
  )
}
