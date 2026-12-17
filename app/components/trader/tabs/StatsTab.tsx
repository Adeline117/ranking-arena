'use client'

/**
 * StatsTab — extracted from TraderProfileClient.tsx to isolate
 * reconciliation scope. SWR revalidations on overview/portfolio tabs
 * no longer trigger a re-render of this subtree.
 */

import React from 'react'
import dynamic from 'next/dynamic'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { Box, Text } from '@/app/components/base'
import { RankingSkeleton } from '@/app/components/ui/Skeleton'
import type { HistoryCompleteness } from '@/lib/data/serving/types'
import HistoryVerificationNotice from '@/app/components/trader/HistoryVerificationNotice'
import type { PositionHistoryEntry } from '@/app/(app)/u/[handle]/components/types'

const StatsPage = dynamic(() => import('@/app/components/trader/stats/StatsPage'), {
  loading: () => <RankingSkeleton />,
})

export interface StatsTabProps {
  visited: boolean
  positionHistory: PositionHistoryEntry[]
  historyCompleteness: HistoryCompleteness | null
  isPro: boolean
  onUnlock: () => void
  /** Historical metrics are quarantined: show the verification placeholder
   *  above any published position history. */
  historyUnderVerification?: boolean
}

const StatsTab = React.memo(function StatsTab({
  visited,
  positionHistory,
  historyCompleteness,
  isPro,
  onUnlock,
  historyUnderVerification = false,
}: StatsTabProps) {
  const { t } = useLanguage()

  if (!visited) {
    return <RankingSkeleton />
  }

  if (historyUnderVerification) {
    // Keep any published position history.
    return (
      <>
        <HistoryVerificationNotice />
        {positionHistory.length > 0 && (
          <StatsPage
            positionHistory={positionHistory}
            historyCompleteness={historyCompleteness}
            isPro={isPro}
            onUnlock={onUnlock}
          />
        )}
      </>
    )
  }

  if (
    positionHistory.length > 0 ||
    (historyCompleteness && historyCompleteness.state !== 'complete')
  ) {
    return (
      <StatsPage
        positionHistory={positionHistory}
        historyCompleteness={historyCompleteness}
        isPro={isPro}
        onUnlock={onUnlock}
      />
    )
  }

  return (
    <Box
      style={{
        padding: tokens.spacing[6],
        background: tokens.colors.bg.secondary,
        borderRadius: tokens.radius.xl,
        border: `1px solid ${tokens.colors.border.primary}`,
        textAlign: 'center',
      }}
    >
      <Text size="sm" color="tertiary">
        {t('noStatsData')}
      </Text>
    </Box>
  )
})

export default StatsTab
