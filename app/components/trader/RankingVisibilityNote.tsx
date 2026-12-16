'use client'

import { Text } from '@/app/components/base'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

/**
 * Why a followed / watchlisted trader has no ranking metrics. The reasons
 * come from `ranking_visibility_reason` on /api/following and /api/watchlist.
 */
const REASON_KEYS = {
  source_not_publicly_rankable: 'rankingVisibilitySourceNotRankable',
  public_cohort_unavailable: 'rankingVisibilityReadFailed',
  public_rank_unavailable: 'rankingVisibilityNotRanked',
  public_cohort_unverified: 'rankingVisibilityUnmatched',
} as const

export function rankingVisibilityNoteKey(reason: string | null | undefined) {
  if (!reason || !Object.hasOwn(REASON_KEYS, reason)) return null
  return REASON_KEYS[reason as keyof typeof REASON_KEYS]
}

export default function RankingVisibilityNote({ reason }: { reason?: string | null }) {
  const { t } = useLanguage()
  const key = rankingVisibilityNoteKey(reason)
  if (!key) return null
  return (
    <Text size="xs" color="tertiary">
      {t(key)}
    </Text>
  )
}
