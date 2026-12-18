'use client'

import Link from 'next/link'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '../Providers/LanguageProvider'
import { features } from '@/lib/features'

interface FooterColumn {
  title: string
  links: { href: string; label: string; external?: boolean }[]
}

export default function Footer() {
  const { t, language } = useLanguage()

  const columns: FooterColumn[] = [
    {
      title: t('footerProduct'),
      links: [
        { href: '/', label: t('footerRankings') },
        { href: '/market', label: t('footerMarket') },
        ...(features.claim ? [{ href: '/claim', label: t('claimTrader') }] : []),
        { href: '/pricing', label: t('footerPricing') },
        { href: '/api-docs', label: t('footerApi') },
      ],
    },
    // Community column (Hot, Groups) exists only while social is on.
    ...(features.social
      ? [
          {
            title: t('footerCommunity'),
            links: [
              { href: '/hot', label: t('hot') },
              { href: '/groups', label: t('footerGroups') },
            ],
          },
        ]
      : []),
    {
      title: t('footerLegal'),
      links: [
        { href: '/terms', label: t('footerTerms') },
        { href: '/privacy', label: t('footerPrivacy') },
        { href: '/terms#disclaimer', label: t('footerDisclaimer') },
        { href: '/dmca', label: t('footerDmca') },
      ],
    },
    {
      title: t('footerAbout'),
      links: [
        { href: '/about', label: t('aboutTitle') },
        { href: '/methodology', label: t('footerMethodology') },
        { href: '/u/adelinewen1107', label: t('footerContact') },
        { href: '/help', label: t('footerHelp') },
        { href: '/status', label: t('footerStatus') },
      ],
    },
  ]

  return (
    <footer
      style={{
        marginTop: tokens.spacing[8],
        borderTop: `1px solid var(--color-border-primary)`,
        maxWidth: 1200,
        marginLeft: 'auto',
        marginRight: 'auto',
        padding: `${tokens.spacing[10]} ${tokens.spacing[4]} ${tokens.spacing[8]}`,
      }}
    >
      {/* Column grid */}
      <div
        className="footer-columns"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          gap: tokens.spacing[6],
          marginBottom: tokens.spacing[6],
        }}
      >
        {columns.map((col) => (
          <div key={col.title}>
            <p
              style={{
                fontSize: tokens.typography.fontSize.xs,
                fontWeight: tokens.typography.fontWeight.bold,
                color: 'var(--color-text-primary)',
                marginBottom: 12,
                letterSpacing: '0.5px',
                textTransform: language === 'en' ? 'uppercase' : undefined,
              }}
            >
              {col.title}
            </p>
            <ul
              style={{
                listStyle: 'none',
                margin: 0,
                padding: 0,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {col.links.map((link) => (
                <li key={link.href}>
                  {link.external ? (
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="footer-link"
                      style={{
                        fontSize: tokens.typography.fontSize.sm,
                        color: 'var(--color-text-tertiary)',
                        textDecoration: 'none',
                        transition: `color ${tokens.transition.fast}`,
                      }}
                    >
                      {link.label}
                    </a>
                  ) : (
                    <Link
                      href={link.href}
                      prefetch={false}
                      className="footer-link"
                      style={{
                        fontSize: tokens.typography.fontSize.sm,
                        color: 'var(--color-text-tertiary)',
                        textDecoration: 'none',
                        transition: `color ${tokens.transition.fast}`,
                      }}
                    >
                      {link.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {/* Social + copyright row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          paddingTop: 20,
          borderTop: `1px solid var(--color-border-primary)`,
          transition: `border-color ${tokens.transition.base}`,
        }}
      >
        <p
          style={{
            fontSize: tokens.typography.fontSize.xs,
            color: 'var(--color-text-tertiary)',
            margin: 0,
          }}
        >
          &copy; {new Date().getFullYear()} Arena. {t('footerSlogan')}
        </p>

        {/* X / Twitter */}
        <a
          href="https://x.com/Arena_English"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="X / Twitter"
          className="footer-link"
          style={{
            color: 'var(--color-text-tertiary)',
            transition: `color ${tokens.transition.fast}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: 44,
            minHeight: 44,
          }}
        >
          <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor">
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
          </svg>
        </a>

        {/* Feedback / Help */}
        <a
          href="/help"
          className="footer-link"
          style={{
            color: 'var(--color-text-tertiary)',
            transition: `color ${tokens.transition.fast}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            fontSize: tokens.typography.fontSize.xs,
            textDecoration: 'none',
            minHeight: 44,
          }}
        >
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          {t('helpAndFeedback')}
        </a>
      </div>

      {/* Disclaimer */}
      <p
        style={{
          fontSize: tokens.typography.fontSize.xs,
          color: 'var(--color-text-tertiary)',
          lineHeight: 1.6,
          marginTop: 16,
          marginBottom: 0,
        }}
      >
        {t('footerDisclaimerText')}
      </p>

      {/* Legal entity + contact */}
      <p
        style={{
          fontSize: tokens.typography.fontSize.xs,
          color: 'var(--color-text-tertiary)',
          lineHeight: 1.6,
          marginTop: 8,
          marginBottom: 0,
        }}
      >
        {t('footerLegalEntity')}
      </p>
    </footer>
  )
}
