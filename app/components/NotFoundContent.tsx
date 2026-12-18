'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { tokens } from '@/lib/design-tokens'
import { features } from '@/lib/features'
import { Search, Flame, Users, BarChart3, LogIn } from 'lucide-react'

// Shared 404 content, rendered by BOTH:
//   - app/not-found.tsx        (root — unmatched URLs, wrapped in the (app) shell)
//   - app/(app)/not-found.tsx  (segment — notFound() thrown inside (app) pages)
//
// Both render inside the real TopNav app shell. Never add a second fixed header
// here: one at zIndex.sticky (200) stacked on top of TopNav intercepted clicks
// on the EN/theme/Login buttons (dead-click bug, QA exhaustive-sweep 2026-07).

// CSS styles
const injectStyles = () => {
  if (typeof window === 'undefined') return
  if (document.getElementById('not-found-styles')) return

  const style = document.createElement('style')
  style.id = 'not-found-styles'
  style.textContent = `
    /* Simplified 404 — removed float/glitch/orbit/pulse animations (AI slop) */

    @keyframes fadeInUp {
      from {
        opacity: 0;
        transform: translateY(30px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }

    /* Removed buttonHover infinite pulse — static hover shadow instead */

    @keyframes lineGrow {
      from { width: 0; opacity: 0; }
      to { width: 100%; opacity: 1; }
    }

    .not-found-bg {
      position: fixed;
      inset: 0;
      background: var(--color-bg-primary);
      z-index: 0;
    }

    .glow-orb {
      position: absolute;
      border-radius: 50%;
      filter: blur(60px);
      opacity: 0.4;
    }

    .number-404 {
      /* Static — no float/glitch animation */
    }

    .floating-element {
      position: absolute;
    }

    .content-section {
      animation: fadeInUp 0.8s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      opacity: 0;
    }

    .action-button {
      transition: all 0.3s cubic-bezier(0.16, 1, 0.3, 1);
      position: relative;
      overflow: hidden;
    }

    .action-button::before {
      content: '';
      position: absolute;
      inset: 0;
      background: linear-gradient(135deg, var(--glass-border-light) 0%, transparent 50%);
      opacity: 0;
      transition: opacity 0.3s ease;
    }

    .action-button:hover::before {
      opacity: 1;
    }

    .action-button.primary:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 16px var(--color-accent-primary-30);
    }

    .action-button.secondary:hover {
      transform: translateY(-2px);
      border-color: ${tokens.colors.accent.brand} !important;
      color: ${tokens.colors.accent.brand} !important;
      box-shadow: 0 4px 20px var(--color-accent-primary-20);
    }

    .decorative-line {
      height: 1px;
      background: linear-gradient(90deg, transparent 0%, var(--color-accent-primary-30) 50%, transparent 100%);
      animation: lineGrow 1.5s ease forwards;
    }

    .suggestion-card {
      transition: all 0.3s ease;
      cursor: pointer;
    }

    .suggestion-card:hover {
      transform: translateY(-4px);
      background: var(--color-accent-primary-10) !important;
      border-color: var(--color-accent-primary-30) !important;
    }

    .suggestion-card:focus-visible {
      outline: 2px solid var(--color-accent-primary);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .glow-orb,
      .number-404,
      .floating-element,
      .content-section,
      .action-button,
      .action-button.primary:hover,
      .decorative-line,
      .orbit-particle {
        animation: none !important;
        transition: none !important;
      }
      .content-section {
        opacity: 1 !important;
      }
    }
  `
  document.head.appendChild(style)
}

export default function NotFoundContent({ inAppShell = true }: { inAppShell?: boolean }) {
  const [mounted, setMounted] = useState(false)
  const { t } = useLanguage()

  useEffect(() => {
    injectStyles()
    setMounted(true)
  }, [])

  // TopNav (app shell) is sticky and occupies 56px of document flow — subtract
  // it so the centered content doesn't force extra scroll.
  const minHeight = inAppShell ? 'calc(100vh - 56px)' : '100vh'

  if (!mounted) {
    // SSR / no-JS fallback — renders basic content before hydration
    return (
      <div
        style={{
          minHeight,
          background: tokens.colors.bg.primary,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          color: tokens.colors.text.primary,
        }}
      >
        <h1
          style={{
            fontSize: 64,
            fontWeight: 900,
            marginBottom: 16,
            color: tokens.colors.accent.brand,
          }}
        >
          404
        </h1>
        <p style={{ fontSize: 18, marginBottom: 24, color: tokens.colors.text.secondary }}>
          {t('notFoundTitle')}
        </p>
        <a
          href="/"
          style={{
            padding: '12px 24px',
            background: tokens.colors.accent.brand,
            color: 'var(--color-on-accent)',
            borderRadius: tokens.radius.md,
            textDecoration: 'none',
            fontSize: 16,
            fontWeight: 600,
          }}
        >
          Back to Home
        </a>
      </div>
    )
  }

  return (
    <>
      <div
        style={{
          minHeight,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          // TopNav is sticky (in flow) in both callers — no offset needed.
          paddingTop: 24,
          paddingBottom: 100, // Account for mobile bottom nav
          color: tokens.colors.text.primary,
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        {/* Animated background */}
        <div className="not-found-bg" />

        {/* Glow orbs */}
        <div
          className="glow-orb"
          style={{
            width: 400,
            height: 400,
            background: `radial-gradient(circle, var(--color-accent-primary-15) 0%, transparent 70%)`,
            top: '30%',
            left: '40%',
            transform: 'translate(-50%, -50%)',
          }}
        />
        <div
          className="glow-orb"
          style={{
            width: 300,
            height: 300,
            background: `radial-gradient(circle, var(--color-accent-primary-10) 0%, transparent 70%)`,
            top: '60%',
            left: '60%',
            transform: 'translate(-50%, -50%)',
            animationDelay: '2s',
          }}
        />

        {/* Floating geometric elements (reduced from 6 to 2 for LCP) */}
        {[0, 3].map((i) => (
          <div
            key={i}
            className="floating-element"
            style={{
              left: `${15 + i * 14}%`,
              top: `${20 + (i % 3) * 25}%`,
              width: 6 + (i % 3) * 4,
              height: 6 + (i % 3) * 4,
              background: `rgba(139, 111, 168, ${0.2 + (i % 3) * 0.1})`,
              borderRadius: i % 2 === 0 ? '50%' : '2px',
              transform: i % 2 === 0 ? 'none' : 'rotate(45deg)',
              animationDelay: `${i * 0.4}s`,
              animationDuration: `${4 + i * 0.5}s`,
            }}
          />
        ))}

        {/* Main content */}
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            textAlign: 'center',
            maxWidth: 500,
          }}
        >
          {/* 404 Number with orbit effect */}
          <div style={{ position: 'relative', marginBottom: 32 }}>
            {/* 404 text */}
            <div
              className="number-404"
              style={{
                fontSize: 140,
                fontWeight: 900,
                lineHeight: 1.2,
                background: `linear-gradient(135deg, ${tokens.colors.accent.brand} 0%, var(--color-accent-primary-30) 100%)`,
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                position: 'relative',
                zIndex: 2,
              }}
            >
              404
            </div>
          </div>

          {/* Title */}
          <h1
            className="content-section"
            style={{
              fontSize: tokens.typography.fontSize['2xl'],
              fontWeight: tokens.typography.fontWeight.bold,
              marginBottom: 12,
              animationDelay: '0.2s',
            }}
          >
            {t('notFoundTitle')}
          </h1>

          {/* Description */}
          <p
            className="content-section"
            style={{
              opacity: 0.6,
              marginBottom: 16,
              fontSize: 16,
              lineHeight: 1.6,
              animationDelay: '0.3s',
            }}
          >
            {t('notFoundDesc')}
          </p>

          {/* Decorative line */}
          <div
            className="decorative-line"
            style={{
              maxWidth: 200,
              margin: '24px auto',
            }}
          />

          {/* Action buttons */}
          <div
            className="content-section"
            style={{
              display: 'flex',
              gap: 14,
              flexWrap: 'wrap',
              justifyContent: 'center',
              marginBottom: 40,
              animationDelay: '0.4s',
            }}
          >
            <Link
              href="/"
              className="action-button primary"
              style={{
                padding: '14px 28px',
                background: `linear-gradient(135deg, ${tokens.colors.accent.brand} 0%, var(--color-brand-deep) 100%)`,
                color: tokens.colors.white,
                borderRadius: tokens.radius.lg,
                textDecoration: 'none',
                fontSize: 16,
                fontWeight: 600,
              }}
            >
              {t('backToHome')}
            </Link>

            <Link
              href="/"
              className="action-button secondary"
              style={{
                padding: '14px 28px',
                background: 'transparent',
                color: tokens.colors.text.primary,
                borderRadius: tokens.radius.lg,
                border: `1px solid ${tokens.colors.border.primary}`,
                textDecoration: 'none',
                fontSize: 16,
                fontWeight: 500,
              }}
            >
              {t('leaderboardBreadcrumb')}
            </Link>
          </div>

          {/* Suggestions */}
          <div
            className="content-section"
            style={{
              animationDelay: '0.5s',
            }}
          >
            <p
              style={{
                fontSize: 13,
                color: tokens.colors.text.tertiary,
                marginBottom: 16,
                fontWeight: 500,
              }}
            >
              {t('notFoundExplore')}
            </p>

            <div
              style={{
                display: 'flex',
                gap: 12,
                justifyContent: 'center',
                flexWrap: 'wrap',
              }}
            >
              {[
                { href: '/search', label: t('search'), Icon: Search },
                ...(features.social
                  ? [
                      { href: '/hot', label: t('hot'), Icon: Flame },
                      { href: '/groups', label: t('groups'), Icon: Users },
                    ]
                  : []),
                { href: '/market', label: t('market'), Icon: BarChart3 },
                { href: '/login', label: t('login'), Icon: LogIn },
              ].map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="suggestion-card"
                  style={{
                    padding: '10px 18px',
                    background: tokens.colors.bg.secondary,
                    border: `1px solid ${tokens.colors.border.primary}`,
                    borderRadius: 10,
                    textDecoration: 'none',
                    color: tokens.colors.text.secondary,
                    fontSize: 13,
                    fontWeight: 500,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <item.Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                  {item.label}
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  )
}
