'use client'

/**
 * One-line marker for trader-detail sections whose historical data is
 * quarantined (public /core projection `cacheState: 'quarantined'`, history
 * `historical_metric_publication_unavailable`). Replaces empty charts and
 * "--" grids with an explicit "under verification" state.
 *
 * `currentRanking` may only carry values from the sealed public ranked
 * leaderboard (first-screen entries with rankingVisibility === 'verified');
 * this component never fetches quarantined data.
 */

import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { Box, Text } from '@/app/components/base'
import { formatROI } from '@/lib/utils/format'

export interface SealedCurrentRanking {
  period: string
  rank: number
  roi: number
}

export interface HistoryVerificationNoticeProps {
  currentRanking?: SealedCurrentRanking | null
}

export default function HistoryVerificationNotice({
  currentRanking,
}: HistoryVerificationNoticeProps) {
  const { t } = useLanguage()

  return (
    <Box
      role="status"
      data-testid="history-verification-notice"
      style={{
        padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
        background: tokens.colors.bg.secondary,
        borderRadius: tokens.radius.lg,
        border: `1px solid ${tokens.colors.border.primary}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: tokens.spacing[3],
      }}
    >
      <Text size="sm" weight="semibold" color="secondary">
        {t('historyVerificationTitle')}
      </Text>

      {currentRanking && (
        <>
          <Text size="sm" color="tertiary">
            {t('historyVerificationCurrentRanking').replace('{period}', currentRanking.period)}
          </Text>
          <Text size="sm" weight="bold" color="primary">
            #{currentRanking.rank}
          </Text>
          <Text
            size="sm"
            weight="bold"
            style={{
              color:
                currentRanking.roi >= 0
                  ? 'var(--color-accent-success)'
                  : 'var(--color-accent-error)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatROI(currentRanking.roi)}
          </Text>
        </>
      )}
    </Box>
  )
}
