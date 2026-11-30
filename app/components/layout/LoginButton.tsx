'use client'

import { usePathname } from 'next/navigation'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '../Providers/LanguageProvider'
import { useLoginModal } from '@/lib/hooks/useLoginModal'

// 已经在认证页时，右上角再放一个「登录」按钮只会重复打开同一个表单。
const AUTH_PATH_PREFIXES = ['/login', '/auth', '/reset-password', '/logout']

export function isAuthPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false
  return AUTH_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

export default function LoginButton() {
  const { t } = useLanguage()
  const { openLoginModal } = useLoginModal()
  const pathname = usePathname()

  if (isAuthPath(pathname)) return null

  return (
    <button
      onClick={() => openLoginModal()}
      aria-label={t('login')}
      tabIndex={0}
      className="btn-press touch-target top-nav-login-link"
      style={{
        padding: `${tokens.spacing[2]} ${tokens.spacing[4]}`,
        borderRadius: tokens.radius.lg,
        background: tokens.gradient.primary,
        color: tokens.colors.white,
        textDecoration: 'none',
        fontWeight: tokens.typography.fontWeight.black,
        fontSize: tokens.typography.fontSize.sm,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 72,
        height: 44,
        border: 'none',
        boxShadow: `0 4px 12px var(--color-accent-primary-40)`,
        cursor: 'pointer',
      }}
    >
      {t('login')}
    </button>
  )
}
