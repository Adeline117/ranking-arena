'use client'

/**
 * One-line marker for trader-detail sections whose historical data is
 * quarantined (public /core projection `cacheState: 'quarantined'`, history
 * `historical_metric_publication_unavailable`). Replaces empty charts and
 * "--" grids with an explicit "under verification" state.
 *
 * It carries no numbers (#825): the profile header and metric cards already
 * show rank and ROI, so repeating them here made the same values appear
 * twice. This component never fetches quarantined data.
 */

import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { Box, Text } from '@/app/components/base'
import { HISTORY_VERIFICATION_NOTICE_PUBLISHED } from './history-verification-publication'

export default function HistoryVerificationNotice() {
  const { t } = useLanguage()

  if (!HISTORY_VERIFICATION_NOTICE_PUBLISHED) return null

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
    </Box>
  )
}
