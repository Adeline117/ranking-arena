import Link from 'next/link'
import Image from 'next/image'
import { tokens } from '@/lib/design-tokens'
import NavLinks from './NavLinks'
import TopNavClient from './TopNavClient'

/**
 * TopNav — server-rendered shell with static logo + nav links.
 * Interactive parts (search, user menu, notifications) live in TopNavClient.
 * This split reduces the initial JS bundle and improves TTFB.
 */
export default function TopNav({
  container = 'content',
}: {
  /**
   * 'content' (default): the 1200px reading width used across the app.
   * 'home': the homepage container (.home-container width + gutter, see
   * critical-css containerCss) so the logo shares the hero/grid left edge.
   */
  container?: 'content' | 'home'
} = {}) {
  const isHome = container === 'home'
  return (
    <header
      className="top-nav top-nav-header"
      style={{
        // #696: solid, theme-aware page background. The 95%-alpha glass fill
        // (+ backdrop blur) let ranking text show through the sticky header
        // once the promo banner scrolled away on phones.
        background: tokens.colors.bg.primary,
        paddingTop: 'env(safe-area-inset-top, 0px)',
        boxShadow: 'var(--shadow-card), var(--shadow-border-glow), var(--shadow-inset-subtle)',
      }}
    >
      <div
        className={`top-nav-container top-nav-inner${isHome ? ' top-nav-inner--home' : ''}`}
        style={
          isHome
            ? { gap: tokens.spacing[2] }
            : {
                paddingLeft: tokens.spacing[3],
                paddingRight: tokens.spacing[3],
                gap: tokens.spacing[2],
              }
        }
      >
        {/* Left: Logo + Nav (server-rendered, zero JS) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacing[4] }}>
          <Link
            href="/"
            className="top-nav-logo top-nav-logo-link touch-target"
            aria-label="Back to Home"
            tabIndex={0}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.spacing[2],
              textDecoration: 'none',
              padding: '4px',
              marginLeft: '-4px',
            }}
          >
            <div
              data-logo-box
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                transition: `opacity ${tokens.transition.base}`,
              }}
            >
              <Image
                src="/logo-symbol-56.png"
                alt="arena"
                width={28}
                height={28}
                priority
                style={{ flexShrink: 0, borderRadius: 4, objectFit: 'contain' }}
              />
              <div
                className="top-nav-logo-word"
                style={{
                  fontSize: '20px',
                  fontWeight: 700,
                  color: 'var(--color-text-primary)',
                  letterSpacing: '-0.3px',
                  fontFamily: 'var(--font-geist-sans), system-ui, sans-serif',
                }}
              >
                <span style={{ color: 'var(--color-brand)', fontWeight: 800 }}>a</span>rena
              </div>
            </div>
          </Link>

          <NavLinks />
        </div>

        {/* Center + Right: interactive client parts */}
        <TopNavClient />
      </div>
    </header>
  )
}
