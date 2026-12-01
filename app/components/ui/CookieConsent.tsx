'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

const LS_KEY = 'cookie_consent'

/** Pages where the mobile bottom nav is hidden (must mirror MobileBottomNav.HIDDEN_PATHS) */
const NAV_HIDDEN_PATHS = ['/login', '/onboarding', '/reset-password', '/auth/callback', '/quiz']

export default function CookieConsent() {
  const [visible, setVisible] = useState(false)
  const bannerRef = useRef<HTMLElement>(null)
  const pathname = usePathname()
  const { t } = useLanguage()

  const isNavHidden = NAV_HIDDEN_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const consent = localStorage.getItem(LS_KEY)
      if (consent !== 'accepted' && consent !== 'rejected') {
        // Delay showing banner — don't fight with LCP on first paint
        timer = setTimeout(() => setVisible(true), 2000)
      }
    } catch {
      // Private browsing/storage denial must not silently suppress consent.
      timer = setTimeout(() => setVisible(true), 2000)
    }
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [])

  // The site only sets strictly necessary cookies (auth/session, preferences);
  // Vercel Analytics, Plausible and Sentry run cookieless and are not gated by
  // this banner. So it is an acknowledgement notice, not a fake "necessary only /
  // accept all" choice that changed nothing — matching the privacy policy.
  // 'accepted' is kept as the stored value so earlier dismissals stay dismissed.
  const handleAcknowledge = () => {
    try {
      localStorage.setItem(LS_KEY, 'accepted')
    } catch {
      // localStorage unavailable
    }
    setVisible(false)
  }

  // Publish the measured height rather than a guessed constant. Copy wraps
  // differently by viewport and language, so a fixed 44px offset still let the
  // sheet cover FABs and the last page controls.
  useLayoutEffect(() => {
    const root = document.documentElement
    const banner = bannerRef.current
    if (!visible || !banner) return

    const publishHeight = () => {
      const height = Math.ceil(banner.getBoundingClientRect().height)
      if (height <= 0) return
      root.style.setProperty('--cookie-consent-height', `${height}px`)
      root.style.setProperty('--transient-bottom-offset', `${height}px`)
    }

    root.classList.add('has-cookie-consent')
    publishHeight()

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publishHeight)
    observer?.observe(banner)
    const mutationObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(publishHeight)
    mutationObserver?.observe(banner, {
      characterData: true,
      childList: true,
      subtree: true,
    })
    window.addEventListener('resize', publishHeight)

    return () => {
      observer?.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener('resize', publishHeight)
      root.classList.remove('has-cookie-consent')
      root.style.removeProperty('--cookie-consent-height')
      root.style.removeProperty('--transient-bottom-offset')
    }
  }, [visible])

  if (!visible) return null

  return (
    <>
      <div className="cookie-consent-spacer" aria-hidden="true" />
      <section
        ref={bannerRef}
        role="region"
        aria-live="polite"
        aria-labelledby="cookie-consent-title"
        aria-describedby="cookie-consent-description"
        className="cookie-consent"
        style={{
          bottom: isNavHidden
            ? 'var(--safe-area-inset-bottom, 0px)'
            : 'calc(var(--mobile-nav-height, 60px) + var(--safe-area-inset-bottom, 0px))',
          zIndex: tokens.zIndex.overlay,
        }}
      >
        <div className="cookie-consent-inner">
          <h2 id="cookie-consent-title" className="sr-only">
            {t('cookieSettings')}
          </h2>
          <p id="cookie-consent-description" className="cookie-consent-description">
            {t('cookieNoticeText')}{' '}
            <Link href="/privacy" prefetch={false} className="cookie-consent-privacy-link">
              {t('privacyPolicy')}
            </Link>
          </p>
          <button
            type="button"
            onClick={handleAcknowledge}
            className="cookie-consent-action cookie-consent-action-primary"
          >
            {t('cookieNoticeAck')}
          </button>
        </div>
      </section>
    </>
  )
}
