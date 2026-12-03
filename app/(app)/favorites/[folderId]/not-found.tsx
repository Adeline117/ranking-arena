'use client'

import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

export default function NotFound() {
  const { t } = useLanguage()
  return (
    <div
      style={{
        minHeight: '60vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: tokens.spacing[8],
        textAlign: 'center',
      }}
    >
      <h1
        style={{
          fontSize: 24,
          fontWeight: 700,
          marginBottom: tokens.spacing[3],
          color: tokens.colors.text.primary,
        }}
      >
        {t('folderNotFound')}
      </h1>
      <p
        style={{
          fontSize: 14,
          color: tokens.colors.text.secondary,
          marginBottom: tokens.spacing[6],
        }}
      >
        {t('folderNotFoundDesc')}
      </p>
      <div style={{ display: 'flex', gap: 12 }}>
        <Link
          href="/saved?tab=posts"
          style={{
            padding: '10px 28px',
            borderRadius: tokens.radius.md,
            background: tokens.colors.accent.brand,
            color: tokens.colors.white,
            textDecoration: 'none',
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          {t('backToFavorites')}
        </Link>
        <Link
          href="/"
          style={{
            padding: '10px 28px',
            borderRadius: tokens.radius.md,
            background: tokens.colors.bg.tertiary,
            color: tokens.colors.text.primary,
            textDecoration: 'none',
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          {t('backToHome')}
        </Link>
      </div>
    </div>
  )
}
