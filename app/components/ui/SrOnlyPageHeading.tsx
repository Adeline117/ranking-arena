'use client'

import { useLanguage } from '@/app/components/Providers/LanguageProvider'

/**
 * Visually hidden page <h1> for pages whose visible title lives inside an
 * interactive or client-owned widget. Gives screen-reader / heading navigation
 * a page title without changing layout. `text` wins when non-empty; otherwise
 * the translated `fallbackKey` is used.
 */
export default function SrOnlyPageHeading({
  text,
  fallbackKey,
}: {
  text?: string | null
  fallbackKey: string
}) {
  const { t } = useLanguage()
  const label = text?.trim() || t(fallbackKey)
  return <h1 className="sr-only">{label}</h1>
}
