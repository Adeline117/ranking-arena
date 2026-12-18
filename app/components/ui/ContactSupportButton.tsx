'use client'

import { useState, useRef, type CSSProperties } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase/client'
import { useToast } from './Toast'
import { tokens } from '@/lib/design-tokens'
import { BUTTON_SIZE_STYLES, MessageIcon } from './button-styles'
import { getCsrfHeaders } from '@/lib/api/client'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { logger } from '@/lib/logger'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { SUPPORT_EMAIL } from '@/lib/constants/urls'
import { features } from '@/lib/features'

const SUPPORT_HANDLE = 'Adeline'

type ContactSupportButtonProps = {
  size?: 'sm' | 'md' | 'lg'
  fullWidth?: boolean
  variant?: 'default' | 'link' | 'card'
  label?: string
  className?: string
}

export default function ContactSupportButton({
  size = 'md',
  fullWidth = false,
  variant = 'default',
  label,
  className = '',
}: ContactSupportButtonProps) {
  const router = useRouter()
  const { showToast } = useToast()
  const { t } = useLanguage()
  const [loading, setLoading] = useState(false)
  // Shared auth store: it has an explicit "not known yet" state, so the card
  // never shows the signed-out variant to a member (or the reverse) on first paint.
  const auth = useAuthSession()
  const authPending = !auth.authChecked || auth.loading
  const currentUserId = authPending ? null : auth.userId
  const pendingRef = useRef(false)
  const supportUserIdRef = useRef<string | null>(null)

  // Resolved lazily on click (and cached) so anonymous visitors never
  // trigger a user_profiles query. ilike = case-insensitive handle match.
  const resolveSupportUserId = async (): Promise<string | null> => {
    if (supportUserIdRef.current) return supportUserIdRef.current

    const { data: supportUser } = await supabase
      .from('user_profiles')
      .select('id')
      .ilike('handle', SUPPORT_HANDLE)
      .maybeSingle()

    supportUserIdRef.current = supportUser?.id || null
    return supportUserIdRef.current
  }

  const handleClick = async () => {
    // Check pending state FIRST to prevent race conditions
    // No action while the viewer is unknown: neither the DM nor the login bounce.
    if (pendingRef.current || loading || authPending) return
    pendingRef.current = true

    if (!currentUserId) {
      showToast(t('pleaseLoginToContactSupport'), 'warning')
      router.push('/login?redirect=/help')
      pendingRef.current = false
      return
    }

    const supportUserId = await resolveSupportUserId()

    if (!supportUserId) {
      showToast(t('supportUnavailable'), 'error')
      pendingRef.current = false
      return
    }

    if (currentUserId === supportUserId) {
      showToast(t('youAreSupport'), 'info')
      pendingRef.current = false
      return
    }

    setLoading(true)
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()

      const response = await fetch('/api/messages/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
          ...getCsrfHeaders(),
        },
        body: JSON.stringify({
          senderId: currentUserId,
          receiverId: supportUserId,
        }),
      })

      const data = await response.json()

      if (response.ok) {
        router.push(`/messages/${data.conversation_id}`)
      } else {
        if (
          data.error === '该用户已关闭私信功能' ||
          data.error === 'User has disabled direct messages'
        ) {
          showToast(t('supportCannotReceiveMessages'), 'warning')
        } else {
          showToast(data.error || t('cannotContactSupport'), 'error')
        }
      }
    } catch (error) {
      logger.error('Contact support error:', error)
      showToast(t('operationFailedRetry'), 'error')
    } finally {
      setLoading(false)
      pendingRef.current = false
    }
  }

  const defaultLabel = label || t('contactSupport')

  const sizeStyles = BUTTON_SIZE_STYLES

  // Support chat is a direct message, which is social. With the flag off the
  // card falls back to the support mailbox below; the plain button and link
  // variants (which can only open a DM) are not rendered.
  if (!features.social && variant !== 'card') return null

  if (variant === 'link') {
    return (
      <button
        onClick={handleClick}
        disabled={loading}
        className={className}
        style={{
          background: 'none',
          border: 'none',
          color: 'var(--color-pro-gradient-start)',
          cursor: loading ? 'not-allowed' : 'pointer',
          textDecoration: 'underline',
          padding: 0,
          fontSize: 'inherit',
          fontWeight: 500,
          opacity: loading ? 0.6 : 1,
        }}
      >
        {loading ? t('redirecting') : defaultLabel}
      </button>
    )
  }

  if (variant === 'card') {
    const cardStyle: CSSProperties = {
      display: 'flex',
      alignItems: 'center',
      gap: tokens.spacing[3],
      padding: tokens.spacing[4],
      background: 'var(--color-bg-secondary)',
      border: '1px solid var(--color-border-primary)',
      borderRadius: tokens.radius.xl,
      cursor: loading ? 'not-allowed' : 'pointer',
      opacity: loading ? 0.6 : 1,
      transition: 'all 0.2s',
      width: fullWidth ? '100%' : 'auto',
      textAlign: 'left',
      minWidth: 0,
    }
    const cardBody = (subLabel: string) => (
      <>
        <div
          style={{
            width: 48,
            height: 48,
            flexShrink: 0,
            borderRadius: tokens.radius.lg,
            background: 'var(--color-pro-glow)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--color-pro-gradient-start)',
          }}
        >
          <MessageIcon size={22} />
        </div>
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontSize: tokens.typography.fontSize.sm,
              fontWeight: 700,
              color: 'var(--color-text-secondary)',
            }}
          >
            {loading ? t('redirecting') : defaultLabel}
          </div>
          <div
            style={{
              fontSize: tokens.typography.fontSize.xs,
              color: 'var(--color-text-tertiary)',
              marginTop: 2,
              overflowWrap: 'anywhere',
            }}
          >
            {subLabel}
          </div>
        </div>
      </>
    )

    // Viewer not known yet: same card, same size, but no sub-label and no
    // action — nothing to flash before the real variant is known. The
    // non-breaking space keeps the sub-label's line height.
    if (authPending) {
      return (
        <div
          className={className}
          aria-busy="true"
          data-testid="contact-support-card-pending"
          style={{ ...cardStyle, cursor: 'default' }}
        >
          {cardBody('\u00a0')}
        </div>
      )
    }

    // The DM needs an account. A signed-out visitor gets the support mailbox,
    // which works without one, instead of a card that only bounces to login.
    if (!currentUserId || !features.social) {
      return (
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className={className}
          style={{ ...cardStyle, textDecoration: 'none' }}
        >
          {cardBody(SUPPORT_EMAIL)}
        </a>
      )
    }

    return (
      <button
        onClick={handleClick}
        disabled={loading}
        className={className}
        style={cardStyle}
        onMouseEnter={(e) => {
          if (!loading) e.currentTarget.style.borderColor = 'var(--color-accent-primary)'
        }}
        onMouseLeave={(e) => {
          if (!loading) e.currentTarget.style.borderColor = 'var(--color-border-primary)'
        }}
      >
        {cardBody(t('sendMessageToContactUs'))}
      </button>
    )
  }

  return (
    <button
      onClick={handleClick}
      disabled={loading}
      className={className}
      style={{
        ...sizeStyles[size],
        width: fullWidth ? '100%' : 'auto',
        border: `1px solid var(--glass-border-medium)`,
        background: 'var(--glass-bg-light)',
        color: tokens.colors.text.primary,
        fontWeight: 700,
        cursor: loading ? 'not-allowed' : 'pointer',
        opacity: loading ? 0.6 : 1,
        transition: 'all 200ms ease',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: tokens.spacing[1.5],
      }}
      onMouseEnter={(e) => {
        if (!loading)
          e.currentTarget.style.background = 'var(--glass-bg-medium, rgba(255,255,255,0.08))'
      }}
      onMouseLeave={(e) => {
        if (!loading) e.currentTarget.style.background = 'var(--glass-bg-light)'
      }}
    >
      <MessageIcon size={size === 'sm' ? 14 : 16} />
      {loading ? '...' : defaultLabel}
    </button>
  )
}
