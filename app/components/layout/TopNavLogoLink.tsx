'use client'

import type { CSSProperties, ReactNode } from 'react'
import Link from 'next/link'
import { useLanguage } from '../Providers/LanguageProvider'

/**
 * Logo link of the top nav. Split out of the server-rendered TopNav shell only
 * so its accessible name follows the viewer's language (#848) — the logo
 * markup itself is still passed in from the server component.
 */
export default function TopNavLogoLink({
  children,
  style,
}: {
  children: ReactNode
  style?: CSSProperties
}) {
  const { t } = useLanguage()
  return (
    <Link
      href="/"
      className="top-nav-logo top-nav-logo-link touch-target"
      aria-label={t('backToHome')}
      tabIndex={0}
      style={style}
    >
      {children}
    </Link>
  )
}
