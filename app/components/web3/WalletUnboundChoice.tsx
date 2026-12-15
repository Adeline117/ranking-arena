'use client'

/**
 * WalletUnboundChoice
 *
 * Shown after a logged-out wallet signature when the wallet is linked to no
 * Arena account (#955 D-08). Nothing has been created yet. The person either
 * logs in to the account they already have and binds the wallet in Settings,
 * or explicitly creates a separate wallet-only account (which re-signs).
 *
 * Rendered inline (not as a modal) because it lives inside the login page and
 * the login modal; nesting a second dialog there would fight its focus trap.
 */

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { tokens } from '@/lib/design-tokens'

/** Log in first, then land on the wallet-binding section of Settings. */
export const WALLET_BIND_LOGIN_HREF = `/login?returnUrl=${encodeURIComponent(
  '/settings?section=wallet'
)}`

interface WalletUnboundChoiceProps {
  address: string
  creating: boolean
  onCreateAccount: () => void
  onCancel: () => void
  /** Called before following the "log in first" link (e.g. to close a modal). */
  onLoginInstead?: () => void
}

const optionStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: tokens.spacing[2],
  padding: tokens.spacing[3],
  borderRadius: tokens.radius.md,
  border: `1px solid ${tokens.colors.border.primary}`,
  background: tokens.colors.bg.tertiary,
}

const optionTitleStyle: React.CSSProperties = {
  margin: 0,
  fontSize: tokens.typography.fontSize.sm,
  fontWeight: tokens.typography.fontWeight.semibold,
  color: tokens.colors.text.primary,
}

const optionBodyStyle: React.CSSProperties = {
  margin: 0,
  fontSize: tokens.typography.fontSize.xs,
  lineHeight: tokens.typography.lineHeight.snug,
  color: tokens.colors.text.secondary,
}

const actionStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: `${tokens.spacing[2]} ${tokens.spacing[3]}`,
  borderRadius: tokens.radius.md,
  fontSize: tokens.typography.fontSize.sm,
  fontWeight: tokens.typography.fontWeight.semibold,
  textDecoration: 'none',
  cursor: 'pointer',
}

export function WalletUnboundChoice({
  address,
  creating,
  onCreateAccount,
  onCancel,
  onLoginInstead,
}: WalletUnboundChoiceProps) {
  const { t } = useLanguage()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const shortAddress = `${address.slice(0, 6)}...${address.slice(-4)}`

  // Move focus to the explanation so keyboard and screen-reader users notice
  // that the sign-in stopped and needs a decision.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  return (
    <section
      aria-labelledby="wallet-unbound-title"
      data-testid="wallet-unbound-choice"
      style={{
        marginTop: tokens.spacing[2],
        display: 'flex',
        flexDirection: 'column',
        gap: tokens.spacing[3],
      }}
    >
      <div>
        <h3
          id="wallet-unbound-title"
          ref={headingRef}
          tabIndex={-1}
          style={{ ...optionTitleStyle, fontSize: tokens.typography.fontSize.base }}
        >
          {t('siweUnboundTitle')}
        </h3>
        <p style={{ ...optionBodyStyle, marginTop: tokens.spacing[1] }}>
          <span style={{ fontFamily: 'monospace' }}>{shortAddress}</span>
          {' · '}
          {t('siweUnboundBody')}
        </p>
      </div>

      <div style={optionStyle}>
        <h4 style={optionTitleStyle}>{t('siweUnboundHaveAccountTitle')}</h4>
        <p style={optionBodyStyle}>{t('siweUnboundHaveAccountBody')}</p>
        <Link
          href={WALLET_BIND_LOGIN_HREF}
          onClick={() => {
            onLoginInstead?.()
            onCancel()
          }}
          style={{
            ...actionStyle,
            background: tokens.colors.accent.brand,
            color: tokens.colors.white,
          }}
        >
          {t('siweUnboundLoginAndLink')}
        </Link>
      </div>

      <div style={optionStyle}>
        <h4 style={optionTitleStyle}>{t('siweUnboundCreateTitle')}</h4>
        <p style={optionBodyStyle}>{t('siweUnboundCreateBody')}</p>
        <button
          type="button"
          onClick={onCreateAccount}
          disabled={creating}
          aria-busy={creating}
          style={{
            ...actionStyle,
            background: 'transparent',
            border: `1px solid ${tokens.colors.border.primary}`,
            color: tokens.colors.text.primary,
            cursor: creating ? 'not-allowed' : 'pointer',
            opacity: creating ? 0.7 : 1,
          }}
        >
          {t('siweUnboundCreateButton')}
        </button>
      </div>

      <button
        type="button"
        onClick={onCancel}
        style={{
          ...actionStyle,
          alignSelf: 'center',
          background: 'transparent',
          border: 'none',
          color: tokens.colors.text.tertiary,
        }}
      >
        {t('cancel')}
      </button>
    </section>
  )
}

export default WalletUnboundChoice
