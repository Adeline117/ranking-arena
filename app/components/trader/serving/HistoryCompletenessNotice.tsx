'use client'

import { Box, Text } from '@/app/components/base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { alpha, tokens } from '@/lib/design-tokens'
import type { HistoryCompleteness } from '@/lib/data/serving/types'

export interface HistoryCompletenessNoticeProps {
  completeness: HistoryCompleteness | null | undefined
}

/**
 * One-line fail-closed marker for history that cannot support rankings.
 * Complete history intentionally renders no badge: the notice is reserved for
 * a limitation users must see before interpreting the rows.
 */
export default function HistoryCompletenessNotice({
  completeness,
}: HistoryCompletenessNoticeProps) {
  const { t } = useLanguage()
  if (!completeness || completeness.state === 'complete') return null

  const partial = completeness.state === 'partial'
  const title = t(partial ? 'historyCompletenessPartialTitle' : 'historyCompletenessUnknownTitle')
  const description = t(
    partial ? 'historyCompletenessPartialDescription' : 'historyCompletenessUnknownDescription'
  )

  return (
    <Box
      role="status"
      aria-label={title}
      data-history-completeness={completeness.state}
      data-history-evidence={completeness.evidenceState}
      style={{
        padding: `${tokens.spacing[1.5]} ${tokens.spacing[3]}`,
        marginBottom: tokens.spacing[3],
        borderRadius: tokens.radius.md,
        background: alpha(tokens.colors.accent.warning, partial ? 8 : 5),
        border: `1px solid ${alpha(tokens.colors.accent.warning, partial ? 26 : 18)}`,
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'baseline',
        gap: tokens.spacing[2],
      }}
    >
      <Text size="xs" weight="semibold" style={{ color: tokens.colors.accent.warning }}>
        {title}
      </Text>
      <Text size="xs" color="tertiary">
        {description}
      </Text>
    </Box>
  )
}
