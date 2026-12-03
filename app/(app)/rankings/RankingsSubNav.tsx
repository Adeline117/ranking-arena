'use client'

import { usePathname } from 'next/navigation'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import Breadcrumb from '@/app/components/ui/Breadcrumb'
import enFull from '@/lib/i18n/en'
import { registerFullDict } from '@/lib/i18n'

// Rankings routes use feature-level copy that is intentionally absent from the
// tiny global core dictionary. Register it synchronously in this route chunk so
// SSR and the first client render resolve the same labels (no raw-key flash or
// hydration replacement on direct links such as /rankings/weekly).
registerFullDict('en', enFull as unknown as Record<string, string>)

// #874: this used to be a tab bar, but every tab except "Traders" was removed
// (2026-07-04), leaving one orphan word above the page title. The two pages
// left under /rankings get the same trail as the trader page instead.
export default function RankingsSubNav() {
  const pathname = usePathname()
  const { t } = useLanguage()

  const current = pathname.startsWith('/rankings/exchanges')
    ? t('exchangeRankingsTitle')
    : pathname.startsWith('/rankings/weekly')
      ? t('rankingsSubNavWeekly')
      : null

  return (
    <Breadcrumb
      items={[
        { label: t('leaderboardBreadcrumb'), href: current ? '/' : undefined },
        ...(current ? [{ label: current }] : []),
      ]}
    />
  )
}
