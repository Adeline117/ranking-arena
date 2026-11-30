'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { tokens } from '@/lib/design-tokens'

/**
 * Shown in place of the comment composer for a signed-out viewer. The old
 * composer accepted typing and only failed on "send" (a near-invisible button),
 * so a visitor could lose a written comment. This sends them to log in and back.
 */
export function CommentLoginPrompt({ t }: { t: (key: string) => string }): React.ReactNode {
  const pathname = usePathname() || '/'
  return (
    <div style={{ marginBottom: tokens.spacing[4] }}>
      <Link
        href={`/login?returnUrl=${encodeURIComponent(pathname)}`}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: 44,
          width: '100%',
          border: `1px solid ${tokens.colors.border.primary}`,
          borderRadius: tokens.radius.xl,
          background: tokens.colors.bg.tertiary,
          color: tokens.colors.accent.primary,
          fontSize: tokens.typography.fontSize.sm,
          fontWeight: tokens.typography.fontWeight.semibold,
          textDecoration: 'none',
        }}
      >
        {t('commentLoginCta')}
      </Link>
    </div>
  )
}
