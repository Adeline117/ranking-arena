'use client'

// 2026-07-12 治 SSR 裸 key:模块顶层同步注册全量 en 字典(路由级代码分割 →
// 只进本路由 chunk,不碰首页 LCP)。SSR 与客户端首绘同模块图 → t() 两端可解
// 全量 key,零键名泄漏、零水合错配,页面保持静态预渲染。
import enFull from '@/lib/i18n/en'
import { registerFullDict } from '@/lib/i18n'
registerFullDict('en', enFull as unknown as Record<string, string>)

import { useState, useEffect } from 'react'
import { PRO_FREE_PROMO } from '@/lib/types/premium'
import Link from 'next/link'
// MobileBottomNav is rendered by root layout — do not duplicate here
import { tokens, alpha } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'
import { useAuthSession } from '@/lib/hooks/useAuthSession'
import { trackEvent } from '@/lib/analytics/track'
import {
  PRICING,
  getPricingFaqData,
  getPricingComparisonData,
} from '@/app/(app)/pricing/membership-config'
import { useDirectCheckout } from '@/lib/hooks/useDirectCheckout'
import { useToast } from '@/app/components/ui/Toast'
import { useProductFacts } from '@/lib/hooks/useProductFacts'
import { buildPricingLoginHref, parsePricingBilling } from '@/lib/premium/pricing-login-intent'
// Aliased: this component has a local `features` list of plan features.
import { features as siteFeatures } from '@/lib/features'

const CheckIcon = ({ size = 16, color }: { size?: number; color?: string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke={color || 'currentColor'}
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <path d="M20 6L9 17L4 12" />
  </svg>
)

const ChevronDownIcon = ({ size = 16 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <path d="M6 9L12 15L18 9" />
  </svg>
)

const LockIcon = ({ size = 14 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
)

/* Helper: t() returns the key itself when missing — treat that as a miss */
function LifetimeOwnedLabel({ label }: { label: string }) {
  return (
    <span
      aria-disabled="true"
      style={{
        display: 'block',
        padding: '14px 0',
        borderRadius: tokens.radius.md,
        border: `1px solid ${tokens.colors.border.primary}`,
        textAlign: 'center',
        color: tokens.colors.text.tertiary,
        fontWeight: tokens.typography.fontWeight.semibold,
        // eslint-disable-next-line no-restricted-syntax -- off-scale by design (matches sibling CTAs)
        fontSize: 15,
        marginTop: tokens.spacing[6],
        cursor: 'default',
      }}
    >
      {label}
    </span>
  )
}

/**
 * Rendered in place of purchase/trial CTAs when the server reports Stripe
 * checkout (or lifetime checkout) is not open — the checkout route would
 * otherwise answer 503 after the click.
 */
function PaymentComingSoonButton({ label }: { label: string }) {
  return (
    <button
      type="button"
      disabled
      style={{
        display: 'block',
        width: '100%',
        padding: '14px 0',
        borderRadius: tokens.radius.md,
        border: `1px solid ${tokens.colors.border.primary}`,
        background: tokens.colors.bg.tertiary,
        textAlign: 'center',
        color: tokens.colors.text.tertiary,
        fontWeight: tokens.typography.fontWeight.semibold,
        // eslint-disable-next-line no-restricted-syntax -- off-scale by design (matches sibling CTAs)
        fontSize: 15,
        marginTop: tokens.spacing[6],
        cursor: 'not-allowed',
      }}
    >
      {label}
    </button>
  )
}

type ViewerPlan =
  | { state: 'anonymous' | 'loading' | 'unknown' }
  | { state: 'ready'; tier: string; plan: string | null }

/**
 * The viewer's REAL subscription (not the PRO_FREE_PROMO-effective tier):
 * an email alone does not mean the viewer is on the Free plan.
 */
function useViewerPlan(
  email: string | null | undefined,
  userId: string | null | undefined,
  getAuthHeadersAsync: (() => Promise<Record<string, string>>) | undefined
): ViewerPlan {
  const [viewerPlan, setViewerPlan] = useState<ViewerPlan>({ state: 'anonymous' })
  useEffect(() => {
    if (!email || !getAuthHeadersAsync) {
      setViewerPlan({ state: 'anonymous' })
      return
    }
    const controller = new AbortController()
    setViewerPlan({ state: 'loading' })
    ;(async () => {
      try {
        const headers = await getAuthHeadersAsync()
        const res = await fetch('/api/subscription', { headers, signal: controller.signal })
        if (!res.ok) throw new Error(`subscription ${res.status}`)
        const json = (await res.json()) as {
          subscription?: { tier?: string; plan?: string | null }
        }
        if (controller.signal.aborted) return
        setViewerPlan({
          state: 'ready',
          tier: json.subscription?.tier ?? 'free',
          plan: json.subscription?.plan ?? null,
        })
      } catch (err) {
        if (controller.signal.aborted) return
        console.warn('[pricing] subscription state unavailable', err)
        setViewerPlan({ state: 'unknown' })
      }
    })()
    return () => controller.abort()
    // userId re-keys the lookup on account switch.
  }, [email, userId, getAuthHeadersAsync])
  return viewerPlan
}

function resolved(value: string, key: string, fallback: string): string {
  return value === key ? fallback : value
}

/* Compact trust strip rendered under checkout CTAs (Stripe / refund / cancel) */
function TrustStrip({ items }: { items: string[] }) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        gap: tokens.spacing[3],
        marginTop: tokens.spacing[3],
      }}
    >
      {items.map((item, i) => (
        <span
          key={item}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            color: tokens.colors.text.tertiary,
          }}
        >
          {i === 0 ? (
            <LockIcon size={11} />
          ) : (
            <CheckIcon size={11} color={tokens.colors.accent.success} />
          )}
          {item}
        </span>
      ))}
    </div>
  )
}

interface BetaFreePricingViewProps {
  t: (key: string) => string
  features: string[]
  viewerIsLifetime: boolean
  lifetimeOwnedLabel: string
}

/**
 * PRO_FREE_PROMO 开启时的定价页(2026-11-30 #695):促销期只讲一件事——
 * 「Beta 期间全部功能免费」。不出现结账/试用/退款/锁定价格等此刻无法兑现的
 * 承诺;正式上线后的价格只作次要参考。开关关闭时整页回到原定价体验。
 */
function BetaFreePricingView({
  t,
  features,
  viewerIsLifetime,
  lifetimeOwnedLabel,
}: BetaFreePricingViewProps) {
  const ty = tokens.typography
  const postLaunchPrices = [
    {
      key: 'monthly',
      label: resolved(t('monthly'), 'monthly', 'Monthly'),
      value: `$${PRICING.monthly.price}/${resolved(t('perMonthShort'), 'perMonthShort', 'mo')}`,
    },
    {
      key: 'yearly',
      label: resolved(t('yearly'), 'yearly', 'Yearly'),
      value: `$${PRICING.yearly.price}/${resolved(t('perYearShort'), 'perYearShort', 'year')}`,
    },
    {
      key: 'lifetime',
      label: resolved(t('pricingLifetimePro'), 'pricingLifetimePro', 'Lifetime Pro'),
      value: `$${PRICING.lifetime.price}`,
    },
  ]
  return (
    <div
      style={{
        minHeight: '100vh',
        background: tokens.colors.bg.primary,
        color: tokens.colors.text.primary,
      }}
    >
      <div
        className="pricing-page-content"
        data-testid="pricing-beta-free"
        style={{
          maxWidth: 720,
          margin: '0 auto',
          padding: `${tokens.spacing[10]} ${tokens.spacing[6]}`,
          textAlign: 'center',
        }}
      >
        <h1
          className="pricing-page-title"
          style={{
            fontSize: 'clamp(24px, 6vw, 36px)',
            fontWeight: ty.fontWeight.extrabold,
            marginBottom: tokens.spacing[3],
            letterSpacing: '-0.02em',
          }}
        >
          {resolved(
            t('pricingPromoTitle'),
            'pricingPromoTitle',
            'Every feature is free during beta'
          )}
        </h1>
        <p
          className="pricing-page-subtitle"
          style={{
            fontSize: ty.fontSize.md,
            color: tokens.colors.text.secondary,
            marginBottom: tokens.spacing[6],
            lineHeight: ty.lineHeight.normal,
          }}
        >
          {resolved(
            t('pricingPromoSubtitle'),
            'pricingPromoSubtitle',
            'Rankings, trader analytics, advanced filters and comparison are all open. No payment or card required.'
          )}
        </p>
        {viewerIsLifetime ? (
          <LifetimeOwnedLabel label={lifetimeOwnedLabel} />
        ) : (
          <Link
            href="/"
            onClick={() => trackEvent('click_upgrade_cta', { plan: 'beta_free' })}
            style={{
              display: 'inline-block',
              padding: `${tokens.spacing[3]} ${tokens.spacing[8]}`,
              borderRadius: tokens.radius.md,
              background: 'var(--color-brand-deep)',
              color: 'var(--color-on-accent, #fff)',
              textDecoration: 'none',
              fontWeight: ty.fontWeight.bold,
              fontSize: ty.fontSize.md,
            }}
          >
            {resolved(t('pricingBetaFreeCta'), 'pricingBetaFreeCta', 'Use every feature for free')}
          </Link>
        )}

        <div
          style={{
            marginTop: tokens.spacing[10],
            padding: tokens.spacing[8],
            borderRadius: tokens.radius.lg,
            border: `1px solid ${tokens.colors.border.primary}`,
            background: tokens.colors.bg.secondary,
            textAlign: 'left',
          }}
        >
          <h2
            style={{
              fontSize: ty.fontSize.lg,
              fontWeight: ty.fontWeight.bold,
              marginBottom: tokens.spacing[4],
            }}
          >
            {resolved(
              t('pricingBetaIncludedTitle'),
              'pricingBetaIncludedTitle',
              'Included free during beta'
            )}
          </h2>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: tokens.spacing[1],
            }}
          >
            {features.map((f) => (
              <li
                key={f}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: tokens.spacing[2],
                  padding: `${tokens.spacing[2]} 0`,
                  fontSize: ty.fontSize.base,
                  color: tokens.colors.text.primary,
                }}
              >
                <CheckIcon size={15} color={tokens.colors.accent.success} /> {f}
              </li>
            ))}
          </ul>
        </div>

        <div
          data-testid="pricing-post-launch"
          style={{
            marginTop: tokens.spacing[8],
            padding: tokens.spacing[6],
            borderRadius: tokens.radius.lg,
            border: `1px dashed ${tokens.colors.border.primary}`,
            textAlign: 'left',
          }}
        >
          <h2
            style={{
              fontSize: ty.fontSize.base,
              fontWeight: ty.fontWeight.semibold,
              color: tokens.colors.text.secondary,
              marginBottom: tokens.spacing[3],
            }}
          >
            {resolved(
              t('pricingPostLaunchTitle'),
              'pricingPostLaunchTitle',
              'Planned prices after launch'
            )}
          </h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: tokens.spacing[6] }}>
            {postLaunchPrices.map((p) => (
              <div key={p.key}>
                <div style={{ fontSize: ty.fontSize.xs, color: tokens.colors.text.tertiary }}>
                  {p.label}
                </div>
                <div
                  style={{
                    fontSize: ty.fontSize.md,
                    fontWeight: ty.fontWeight.semibold,
                    color: tokens.colors.text.secondary,
                  }}
                >
                  {p.value}
                </div>
              </div>
            ))}
          </div>
          <p
            style={{
              marginTop: tokens.spacing[3],
              marginBottom: 0,
              fontSize: ty.fontSize.xs,
              color: tokens.colors.text.tertiary,
              lineHeight: ty.lineHeight.normal,
            }}
          >
            {resolved(
              t('pricingPostLaunchNote'),
              'pricingPostLaunchNote',
              'Paid plans will be announced on the site before they start.'
            )}
          </p>
        </div>
      </div>
    </div>
  )
}

interface PricingPageClientProps {
  lifetimeCount?: number
  /** Server-computed: Stripe checkout runtime is live and configured. */
  paymentsReady: boolean
  /** Server-computed: lifetime one-time checkout is open (implies paymentsReady). */
  lifetimeCheckoutReady: boolean
}

type BillingPeriod = 'monthly' | 'yearly'

function readStoredBilling(): BillingPeriod | null {
  if (typeof window === 'undefined') return null
  try {
    const saved = window.sessionStorage.getItem('pricing-billing')
    return saved === 'monthly' || saved === 'yearly' ? saved : null
  } catch {
    return null
  }
}

function persistBilling(billing: BillingPeriod): void {
  try {
    window.sessionStorage.setItem('pricing-billing', billing)
  } catch {
    // Storage can be denied in private/embedded contexts. The URL and current
    // component state remain the authority for this visit.
  }
}

export default function PricingPageClient({
  lifetimeCount = 0,
  paymentsReady: paymentsRuntimeReady,
  lifetimeCheckoutReady: lifetimeRuntimeReady,
}: PricingPageClientProps) {
  // Launch scope (#1594): while checkout is off every purchase and trial CTA
  // takes the existing "payments not open" branch, so no control on this page
  // can start a checkout or carry a purchase intent through login.
  const paymentsReady = siteFeatures.checkout && paymentsRuntimeReady
  const lifetimeCheckoutReady = siteFeatures.checkout && lifetimeRuntimeReady
  const { email, userId, getAuthHeadersAsync } = useAuthSession()
  const viewerPlan = useViewerPlan(email, userId, getAuthHeadersAsync)
  const viewerIsFree = viewerPlan.state === 'ready' && viewerPlan.tier === 'free'
  const viewerIsLifetime = viewerPlan.state === 'ready' && viewerPlan.plan === 'lifetime'
  const { t } = useLanguage()
  const productFacts = useProductFacts()
  const { showToast } = useToast()
  const [billing, setBillingRaw] = useState<BillingPeriod>(() => {
    // Persist billing selection across React re-mounts caused by Suspense/streaming
    return readStoredBilling() ?? 'yearly'
  })
  const setBilling = (b: BillingPeriod) => {
    persistBilling(b)
    setBillingRaw(b)
  }
  const [openFaqs, setOpenFaqs] = useState<Set<number>>(new Set())

  useEffect(() => {
    trackEvent('view_pricing')
  }, [])

  useEffect(() => {
    const requestedBilling = parsePricingBilling(
      new URLSearchParams(window.location.search).get('billing')
    )
    if (!requestedBilling) return

    persistBilling(requestedBilling)
    setBillingRaw(requestedBilling)
  }, [])

  const features = [
    resolved(t('featureCategoryRanking'), 'featureCategoryRanking', 'Category Rankings'),
    resolved(t('featureScoreBreakdown'), 'featureScoreBreakdown', 'Arena Score Details'),
    resolved(t('featureAdvancedFilter'), 'featureAdvancedFilter', 'Advanced Filters'),
    resolved(t('featureTraderCompare'), 'featureTraderCompare', 'Trader Comparison'),
  ]

  const freeFeatures = [
    resolved(t('freeFeatureRankings'), 'freeFeatureRankings', 'Basic Rankings'),
    // Posts and groups are social: not advertised while the social flag is off.
    ...(siteFeatures.social
      ? [
          resolved(t('freeFeaturePosts'), 'freeFeaturePosts', 'Community Posts'),
          resolved(t('freeFeatureGroups'), 'freeFeatureGroups', 'Public Groups'),
        ]
      : []),
    resolved(t('freeFeatureMarket'), 'freeFeatureMarket', 'Market Overview'),
  ]

  const currentPrice = PRICING[billing]
  const yearlySavings = Math.round((1 - PRICING.yearly.price / 12 / PRICING.monthly.price) * 100)
  // Concrete dollar saving on the yearly plan vs paying monthly for 12 months
  const yearlySaveAmount = (PRICING.monthly.price * 12 - PRICING.yearly.price).toFixed(2)
  // How long Lifetime takes to pay for itself — computed against the currently
  // selected billing basis so the monthly view doesn't quote the yearly price.
  const monthlyRate = billing === 'yearly' ? PRICING.yearly.price / 12 : PRICING.monthly.price
  const lifetimePaybackMonths = Math.round(PRICING.lifetime.price / monthlyRate)
  const {
    checkout: directCheckout,
    isLoading: checkoutLoading,
    error: checkoutError,
    alreadySubscribed,
  } = useDirectCheckout()

  // Show toast when user is already subscribed — with link to manage
  useEffect(() => {
    if (alreadySubscribed) {
      showToast(
        resolved(
          t('alreadyProMember'),
          'alreadyProMember',
          'You already have an active Pro subscription! Go to Settings to manage it.'
        ),
        'success'
      )
    }
  }, [alreadySubscribed, showToast, t])

  // Show toast on checkout error (Stripe API failure, network error)
  useEffect(() => {
    if (checkoutError) {
      showToast(checkoutError, 'error')
    }
  }, [checkoutError, showToast])

  const lifetimeOwnedLabel = resolved(
    t('pricingLifetimeMemberLabel'),
    'pricingLifetimeMemberLabel',
    'You have Lifetime Pro'
  )

  const paymentComingSoonLabel = resolved(
    t('paymentSystemComingSoon'),
    'paymentSystemComingSoon',
    'Payment system coming soon'
  )

  const handleCta =
    email && !alreadySubscribed && !viewerIsLifetime
      ? () => {
          trackEvent('click_upgrade_cta', { plan: billing })
          directCheckout({ plan: billing })
        }
      : undefined

  if (PRO_FREE_PROMO) {
    return (
      <BetaFreePricingView
        t={t}
        features={[...freeFeatures, ...features]}
        viewerIsLifetime={viewerIsLifetime}
        lifetimeOwnedLabel={lifetimeOwnedLabel}
      />
    )
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        background: tokens.colors.bg.primary,
        color: tokens.colors.text.primary,
      }}
    >
      <div
        className="pricing-page-content"
        style={{
          maxWidth: 960,
          margin: '0 auto',
          padding: `${tokens.spacing[10]} ${tokens.spacing[6]}`,
          textAlign: 'center',
        }}
      >
        {/* Header */}
        <h1
          className="pricing-page-title"
          style={{
            fontSize: 'clamp(24px, 6vw, 36px)',
            fontWeight: 800,
            marginBottom: tokens.spacing[3],
            letterSpacing: '-0.02em',
          }}
        >
          {resolved(t('pricingTitle'), 'pricingTitle', 'Upgrade to Pro')}
        </h1>
        <p
          className="pricing-page-subtitle"
          style={{
            fontSize: 17,
            color: tokens.colors.text.secondary,
            marginBottom: tokens.spacing[6],
            lineHeight: 1.5,
          }}
        >
          {resolved(t('pricingSubtitle'), 'pricingSubtitle', 'Unlock all premium features')}
        </p>
        <div
          className="pricing-promo-note"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 16px',
            borderRadius: 20,
            background: 'var(--color-accent-primary-bg, rgba(59, 130, 246, 0.1))',
            color: 'var(--color-accent-primary)',
            fontSize: 14,
            fontWeight: 600,
            marginBottom: tokens.spacing[6],
          }}
        >
          {resolved(
            t('pricingTrialBadge'),
            'pricingTrialBadge',
            '7-day free trial on Pro monthly & yearly. Cancel anytime.'
          )}
        </div>

        {/* Founding member urgency banner */}
        <div
          className="pricing-founding-banner"
          style={{
            maxWidth: 560,
            margin: `0 auto ${tokens.spacing[8]}`,
            padding: `${tokens.spacing[4]} ${tokens.spacing[6]}`,
            background:
              'linear-gradient(135deg, color-mix(in srgb, var(--color-accent-primary, #3b82f6) 12%, var(--color-bg-secondary)) 0%, color-mix(in srgb, var(--color-accent-primary, #3b82f6) 6%, var(--color-bg-secondary)) 100%)',
            border:
              '1px solid color-mix(in srgb, var(--color-accent-primary, #3b82f6) 25%, transparent)',
            borderRadius: tokens.radius.lg,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: tokens.spacing[3],
          }}
        >
          <span
            style={{
              fontSize: 15,
              fontWeight: 700,
              color: 'var(--color-accent-primary, #3b82f6)',
              letterSpacing: '-0.01em',
            }}
          >
            {resolved(
              t('pricingFoundingBanner'),
              'pricingFoundingBanner',
              'Founding Member Offer: Lifetime Pro for ${price} ({spots} spots only)'
            )
              .replace('{price}', String(PRICING.lifetime.price))
              .replace('{spots}', String(PRICING.lifetime.spots))}
          </span>
        </div>

        {/* Social proof stats. Only live facts are shown: no fixed leaderboard
            cadence is promised (publication can pause; rows carry their own
            update time), and the board count renders only when it is live. */}
        {productFacts.sourceBoardCount !== null && (
          <div
            className="pricing-proof-stats"
            style={{
              display: 'flex',
              justifyContent: 'center',
              gap: tokens.spacing[8],
              flexWrap: 'wrap',
              marginBottom: tokens.spacing[10],
            }}
          >
            {[
              {
                value: `${productFacts.sourceBoardCount}+`,
                label: resolved(
                  t('pricingStatExchangesTracked'),
                  'pricingStatExchangesTracked',
                  'Live Exchange Leaderboards'
                ),
              },
            ].map((stat) => (
              <div key={stat.label} style={{ textAlign: 'center', minWidth: 120 }}>
                <div
                  style={{
                    fontSize: 28,
                    fontWeight: 800,
                    background: tokens.gradient.primary,
                    WebkitBackgroundClip: 'text',
                    WebkitTextFillColor: 'transparent',
                    backgroundClip: 'text',
                    letterSpacing: '-0.02em',
                    lineHeight: 1.2,
                  }}
                >
                  {stat.value}
                </div>
                <div style={{ fontSize: 13, color: tokens.colors.text.tertiary, marginTop: 4 }}>
                  {stat.label}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Billing toggle */}
        <div
          className="pricing-billing-toggle"
          style={{
            display: 'inline-flex',
            gap: 4,
            padding: 4,
            borderRadius: tokens.radius.lg,
            background: tokens.colors.bg.secondary,
            marginBottom: tokens.spacing[10],
          }}
        >
          {(['monthly', 'yearly'] as const).map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={billing === b}
              onClick={() => setBilling(b)}
              style={{
                padding: '10px 24px',
                borderRadius: tokens.radius.md,
                border: 'none',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 14,
                background: billing === b ? 'var(--color-brand-deep)' : 'transparent',
                color:
                  billing === b ? 'var(--color-on-accent, #fff)' : tokens.colors.text.secondary,
                transition: 'all 0.2s',
              }}
            >
              {b === 'monthly'
                ? resolved(t('monthly'), 'monthly', 'Monthly')
                : resolved(t('yearly'), 'yearly', 'Yearly')}
              {b === 'yearly' && (
                <span
                  style={{
                    marginLeft: 8,
                    fontSize: 12,
                    fontWeight: 700,
                    color:
                      billing === b ? 'var(--color-on-accent, #fff)' : tokens.colors.accent.brand,
                  }}
                >
                  -{yearlySavings}%
                </span>
              )}
            </button>
          ))}
        </div>

        {/* Plans grid */}
        <div
          className="pricing-plan-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: tokens.spacing[8],
            maxWidth: 720,
            margin: '0 auto',
            alignItems: 'stretch',
            overflow: 'visible',
          }}
        >
          {/* Free Plan */}
          <div
            className="pricing-free-plan"
            style={{
              padding: tokens.spacing[8],
              borderRadius: tokens.radius.lg,
              border: `1px solid ${tokens.colors.border.primary}`,
              background: tokens.colors.bg.secondary,
              textAlign: 'left',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <h3
              style={{
                fontSize: 20,
                fontWeight: 700,
                marginBottom: tokens.spacing[2],
                color: tokens.colors.text.secondary,
              }}
            >
              {resolved(t('pricingPlanFree'), 'pricingPlanFree', 'Free')}
            </h3>
            <p
              style={{
                fontSize: 40,
                fontWeight: 800,
                marginBottom: tokens.spacing[6],
                letterSpacing: '-0.02em',
              }}
            >
              $0
              <span style={{ fontSize: 15, fontWeight: 400, color: tokens.colors.text.secondary }}>
                /{resolved(t('perMonthShort'), 'perMonthShort', 'mo')}
              </span>
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, flex: 1 }}>
              {freeFeatures.map((f) => (
                <li
                  key={f}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 0',
                    fontSize: 14,
                    color: tokens.colors.text.secondary,
                  }}
                >
                  <CheckIcon size={15} /> {f}
                </li>
              ))}
              {features.map((f) => (
                <li
                  key={`locked-${f}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 0',
                    fontSize: 14,
                    color: tokens.colors.text.tertiary,
                  }}
                >
                  <LockIcon size={14} /> {f}
                </li>
              ))}
            </ul>
            {email ? (
              // Only label Free as "current" when the viewer's real
              // subscription is Free — Pro/lifetime members are not on it.
              viewerIsFree && (
                <span
                  aria-disabled="true"
                  style={{
                    display: 'block',
                    padding: '14px 0',
                    borderRadius: tokens.radius.md,
                    border: `1px solid ${tokens.colors.border.primary}`,
                    textAlign: 'center',
                    color: tokens.colors.text.tertiary,
                    fontWeight: 600,
                    fontSize: 15,
                    marginTop: tokens.spacing[6],
                    cursor: 'default',
                    opacity: 0.7,
                  }}
                >
                  {resolved(t('currentPlan'), 'currentPlan', 'Current Plan')}
                </span>
              )
            ) : (
              <Link
                href={buildPricingLoginHref('free', billing)}
                onClick={() => {
                  trackEvent('click_upgrade_cta', { plan: 'free', billing })
                }}
                style={{
                  display: 'block',
                  padding: '14px 0',
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.colors.border.primary}`,
                  textAlign: 'center',
                  color: tokens.colors.text.primary,
                  textDecoration: 'none',
                  fontWeight: 600,
                  fontSize: 15,
                  marginTop: tokens.spacing[6],
                  transition: 'all 0.2s',
                }}
              >
                {resolved(t('getStarted'), 'getStarted', 'Get Started')}
              </Link>
            )}
          </div>

          {/* Pro Plan — elevated with shadow + scale */}
          <div
            className="pricing-pro-plan"
            style={{
              padding: tokens.spacing[8],
              paddingTop: tokens.spacing[10],
              borderRadius: tokens.radius.lg,
              border: `2px solid ${tokens.colors.accent.brand}`,
              background: tokens.colors.bg.secondary,
              textAlign: 'left',
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              transform: 'scale(1.03)',
              boxShadow: `0 20px 40px -15px rgba(139, 111, 168, 0.2), 0 0 0 1px ${alpha(tokens.colors.accent.brand, 13)}`,
            }}
          >
            {/* Badge */}
            <div
              style={{
                position: 'absolute',
                top: -13,
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'var(--color-brand-deep)',
                color: 'var(--color-on-accent, #fff)',
                padding: '5px 18px',
                borderRadius: tokens.radius.full,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                whiteSpace: 'nowrap',
              }}
            >
              {resolved(t('mostPopular'), 'mostPopular', 'MOST POPULAR')}
            </div>

            <h3 style={{ fontSize: 20, fontWeight: 700, marginBottom: tokens.spacing[2] }}>Pro</h3>
            <p
              style={{
                fontSize: 44,
                fontWeight: 800,
                marginBottom: 0,
                letterSpacing: '-0.02em',
                lineHeight: 1.1,
              }}
            >
              ${billing === 'yearly' ? (currentPrice.price / 12).toFixed(2) : currentPrice.price}
              <span style={{ fontSize: 15, fontWeight: 400, color: tokens.colors.text.secondary }}>
                /
                {billing === 'yearly'
                  ? resolved(t('perMonthBilledYearly'), 'perMonthBilledYearly', 'mo')
                  : resolved(t('perMonthShort'), 'perMonthShort', 'mo')}
              </span>
            </p>
            {/* Lifetime anchor cue — surfaces lifetime value next to Pro */}
            <p
              style={{
                fontSize: 12,
                color: tokens.colors.text.tertiary,
                marginTop: 4,
                marginBottom: 0,
              }}
            >
              {(billing === 'yearly'
                ? resolved(
                    t('pricingLifetimeAnchor'),
                    'pricingLifetimeAnchor',
                    'Lifetime pays for itself in ~{months} months vs ${price}/yr'
                  ).replace('{price}', String(PRICING.yearly.price))
                : resolved(
                    t('pricingLifetimeAnchorMonthly'),
                    'pricingLifetimeAnchorMonthly',
                    'Lifetime pays for itself in ~{months} months vs ${price}/mo'
                  ).replace('{price}', String(PRICING.monthly.price))
              ).replace('{months}', String(lifetimePaybackMonths))}
            </p>
            {billing === 'yearly' && (
              <p
                style={{
                  fontSize: 13,
                  color: tokens.colors.text.secondary,
                  marginTop: 6,
                  marginBottom: tokens.spacing[6],
                }}
              >
                ${currentPrice.price}/{resolved(t('perYearShort'), 'perYearShort', 'year')}{' '}
                {'original' in currentPrice && currentPrice.original ? (
                  <s style={{ opacity: 0.6 }}>${currentPrice.original.toFixed(2)}</s>
                ) : null}{' '}
                <span style={{ color: tokens.colors.accent.success, fontWeight: 700 }}>
                  ·{' '}
                  {resolved(
                    t('pricingYearlySaveAmount'),
                    'pricingYearlySaveAmount',
                    'Save ${amount}/yr'
                  ).replace('{amount}', yearlySaveAmount)}
                </span>
              </p>
            )}
            {billing === 'monthly' && <div style={{ marginBottom: tokens.spacing[6] }} />}

            <ul style={{ listStyle: 'none', padding: 0, margin: 0, flex: 1 }}>
              {features.map((f) => (
                <li
                  key={f}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 0',
                    fontSize: 14,
                    color: tokens.colors.text.primary,
                  }}
                >
                  <CheckIcon size={15} color={tokens.colors.accent.brand} /> {f}
                </li>
              ))}
            </ul>

            {/* Direct checkout for logged-in users; login redirect for anonymous */}
            {viewerIsLifetime ? (
              <LifetimeOwnedLabel label={lifetimeOwnedLabel} />
            ) : !paymentsReady ? (
              <PaymentComingSoonButton label={paymentComingSoonLabel} />
            ) : handleCta ? (
              <>
                <button
                  onClick={handleCta}
                  disabled={checkoutLoading}
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: '14px 0',
                    borderRadius: tokens.radius.md,
                    background: checkoutLoading
                      ? tokens.colors.bg.tertiary
                      : 'var(--color-brand-deep)',
                    textAlign: 'center',
                    color: 'var(--color-on-accent, #fff)',
                    border: 'none',
                    fontWeight: 700,
                    fontSize: 15,
                    marginTop: tokens.spacing[6],
                    transition: 'all 0.2s',
                    boxShadow: '0 4px 14px color-mix(in srgb, var(--color-brand) 35%, transparent)',
                    cursor: checkoutLoading ? 'wait' : 'pointer',
                  }}
                >
                  {checkoutLoading
                    ? '...'
                    : resolved(t('upgradeToPro'), 'upgradeToPro', 'Upgrade to Pro')}
                </button>
                <button
                  onClick={() => {
                    trackEvent('click_free_trial', { plan: billing })
                    directCheckout({ plan: billing, trial: true })
                  }}
                  disabled={checkoutLoading}
                  style={{
                    display: 'block',
                    width: '100%',
                    padding: '12px 0',
                    borderRadius: tokens.radius.md,
                    background: 'transparent',
                    textAlign: 'center',
                    color: 'var(--color-brand-text)',
                    border: `1px solid ${tokens.colors.accent.brand}`,
                    fontWeight: 600,
                    fontSize: 14,
                    marginTop: tokens.spacing[3],
                    transition: 'all 0.2s',
                    cursor: checkoutLoading ? 'wait' : 'pointer',
                    opacity: checkoutLoading ? 0.5 : 1,
                  }}
                >
                  {resolved(t('startFreeTrial'), 'startFreeTrial', 'Start 7-Day Free Trial')}
                </button>
              </>
            ) : (
              <>
                <Link
                  href={buildPricingLoginHref('pro', billing)}
                  onClick={() => trackEvent('click_upgrade_cta', { plan: 'pro', billing })}
                  style={{
                    display: 'block',
                    padding: '14px 0',
                    borderRadius: tokens.radius.md,
                    background: 'var(--color-brand-deep)',
                    textAlign: 'center',
                    color: 'var(--color-on-accent, #fff)',
                    textDecoration: 'none',
                    fontWeight: 700,
                    fontSize: 15,
                    marginTop: tokens.spacing[6],
                    transition: 'all 0.2s',
                    boxShadow: '0 4px 14px color-mix(in srgb, var(--color-brand) 35%, transparent)',
                  }}
                >
                  {resolved(t('signUpForPro'), 'signUpForPro', 'Sign Up for Pro')}
                </Link>
                <Link
                  href={buildPricingLoginHref('trial', billing)}
                  onClick={() => trackEvent('click_free_trial', { plan: billing })}
                  style={{
                    display: 'block',
                    padding: '12px 0',
                    borderRadius: tokens.radius.md,
                    background: 'transparent',
                    textAlign: 'center',
                    color: 'var(--color-brand-text)',
                    textDecoration: 'none',
                    border: `1px solid ${tokens.colors.accent.brand}`,
                    fontWeight: 600,
                    fontSize: 14,
                    marginTop: tokens.spacing[3],
                    transition: 'all 0.2s',
                  }}
                >
                  {resolved(t('startFreeTrial'), 'startFreeTrial', 'Start 7-Day Free Trial')}
                </Link>
              </>
            )}

            <p
              style={{
                fontSize: 12,
                color: tokens.colors.text.tertiary,
                textAlign: 'center',
                marginTop: tokens.spacing[2],
                marginBottom: 0,
              }}
            >
              {resolved(
                t('freeTrialDesc'),
                'freeTrialDesc',
                'Try all Pro features free for 7 days. Cancel anytime.'
              )}
            </p>

            <TrustStrip
              items={[
                resolved(
                  t('pricingTrustSecureCheckout'),
                  'pricingTrustSecureCheckout',
                  'Secure checkout by Stripe'
                ),
                resolved(
                  t('pricingTrustMoneyBack'),
                  'pricingTrustMoneyBack',
                  '7-day money-back guarantee'
                ),
                resolved(
                  t('pricingTrustCancelAnytime'),
                  'pricingTrustCancelAnytime',
                  'Cancel anytime'
                ),
              ]}
            />

            <div
              style={{
                marginTop: tokens.spacing[4],
                padding: `${tokens.spacing[3]} ${tokens.spacing[4]}`,
                background:
                  'color-mix(in srgb, var(--color-accent-success, #16c784) 8%, var(--color-bg-secondary))',
                border:
                  '1px solid color-mix(in srgb, var(--color-accent-success, #16c784) 20%, transparent)',
                borderRadius: 8,
                fontSize: 13,
                color: 'var(--color-text-secondary)',
                textAlign: 'center' as const,
                fontWeight: 600,
              }}
            >
              {resolved(
                t('pricingAllFeaturesFree'),
                'pricingAllFeaturesFree',
                'Upgrade to Pro to unlock all features'
              )}
            </div>
          </div>
        </div>

        {/* Founding Member Lifetime Card */}
        <div
          style={{
            maxWidth: 720,
            margin: `${tokens.spacing[6]} auto 0`,
            padding: `0 ${tokens.spacing[0]}`,
          }}
        >
          <div
            style={{
              padding: tokens.spacing[8],
              borderRadius: tokens.radius.lg,
              border: '2px solid var(--color-founding-accent)',
              background:
                'color-mix(in srgb, var(--color-founding-accent) 6%, var(--color-bg-secondary))',
              position: 'relative',
              textAlign: 'left',
            }}
          >
            {/* Badge */}
            <div
              style={{
                position: 'absolute',
                top: -13,
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'var(--color-founding-accent)',
                color: 'var(--color-on-founding)',
                padding: '5px 18px',
                borderRadius: tokens.radius.full,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                whiteSpace: 'nowrap',
              }}
            >
              {resolved(
                t('pricingFoundingMemberBadge'),
                'pricingFoundingMemberBadge',
                'FOUNDING MEMBER \u00b7 FIRST 200 ONLY'
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 24,
              }}
            >
              <div style={{ flex: 1 }}>
                <h3
                  style={{
                    fontSize: 20,
                    fontWeight: 700,
                    marginBottom: 6,
                    color: 'var(--color-founding-accent)',
                  }}
                >
                  {resolved(t('pricingLifetimePro'), 'pricingLifetimePro', 'Lifetime Pro')}
                </h3>
                <p
                  style={{
                    fontSize: 14,
                    color: tokens.colors.text.secondary,
                    marginBottom: 0,
                    lineHeight: 1.6,
                  }}
                >
                  {resolved(
                    t('pricingLifetimeDesc'),
                    'pricingLifetimeDesc',
                    'One-time payment. All Pro features, forever. This price will never be available again.'
                  )}
                </p>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <p
                  style={{
                    fontSize: 44,
                    fontWeight: 800,
                    marginBottom: 0,
                    letterSpacing: '-0.02em',
                    color: 'var(--color-founding-accent)',
                    lineHeight: 1.1,
                  }}
                >
                  ${PRICING.lifetime.price}
                </p>
                <p style={{ fontSize: 13, color: tokens.colors.text.tertiary, marginTop: 2 }}>
                  {resolved(
                    t('pricingLifetimeOneTime'),
                    'pricingLifetimeOneTime',
                    'one-time \u00b7 forever'
                  )}
                </p>
              </div>
            </div>

            {/* Founding member progress bar */}
            {(() => {
              const TOTAL_SPOTS = 200
              const taken = Math.min(lifetimeCount, TOTAL_SPOTS)
              const remaining = TOTAL_SPOTS - taken
              const pct = Math.max(2, (taken / TOTAL_SPOTS) * 100)
              // Below a small threshold the literal "0 / 200 spots taken" reads as
              // dead-on-arrival and kills credibility — show scarcity copy instead.
              const LOW_SPOTS_THRESHOLD = 10
              const showScarcity = taken < LOW_SPOTS_THRESHOLD
              return (
                <div style={{ marginTop: tokens.spacing[6] }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'baseline',
                      marginBottom: 6,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--color-founding-accent)',
                      }}
                    >
                      {showScarcity
                        ? resolved(
                            t('pricingSpotsLimited'),
                            'pricingSpotsLimited',
                            'Limited founding spots · {total} total'
                          ).replace('{total}', String(TOTAL_SPOTS))
                        : resolved(
                            t('pricingSpotsTaken'),
                            'pricingSpotsTaken',
                            '{taken} / {total} spots taken'
                          )
                            .replace('{taken}', String(taken))
                            .replace('{total}', String(TOTAL_SPOTS))}
                    </span>
                    {!showScarcity && (
                      <span style={{ fontSize: 12, color: tokens.colors.text.tertiary }}>
                        {resolved(
                          t('pricingSpotsRemaining'),
                          'pricingSpotsRemaining',
                          '{count} remaining'
                        ).replace('{count}', String(remaining))}
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      height: 6,
                      borderRadius: 999,
                      background:
                        'color-mix(in srgb, var(--color-founding-accent) 18%, var(--color-bg-primary))',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${pct}%`,
                        borderRadius: 999,
                        background: 'linear-gradient(90deg, var(--color-founding-accent), #fbbf24)',
                        transition: 'width 0.6s ease',
                      }}
                    />
                  </div>
                </div>
              )
            })()}

            {viewerIsLifetime ? (
              <LifetimeOwnedLabel label={lifetimeOwnedLabel} />
            ) : !lifetimeCheckoutReady ? (
              <PaymentComingSoonButton label={paymentComingSoonLabel} />
            ) : handleCta ? (
              <button
                onClick={() => {
                  trackEvent('click_upgrade_cta', { plan: 'lifetime' })
                  directCheckout({ plan: 'lifetime', billing })
                }}
                disabled={checkoutLoading}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: '14px 0',
                  borderRadius: tokens.radius.md,
                  background: checkoutLoading
                    ? tokens.colors.bg.tertiary
                    : 'var(--color-founding-accent)',
                  textAlign: 'center',
                  color: checkoutLoading
                    ? tokens.colors.text.secondary
                    : 'var(--color-on-founding)',
                  border: 'none',
                  fontWeight: 700,
                  fontSize: 15,
                  marginTop: tokens.spacing[6],
                  transition: 'all 0.2s',
                  boxShadow: '0 4px 14px var(--color-founding-accent-shadow)',
                  cursor: checkoutLoading ? 'wait' : 'pointer',
                }}
              >
                {checkoutLoading
                  ? '...'
                  : resolved(
                      t('pricingGetFoundingAccess'),
                      'pricingGetFoundingAccess',
                      'Get Founding Member Access'
                    )}
              </button>
            ) : (
              <Link
                href={buildPricingLoginHref('lifetime', billing)}
                onClick={() => trackEvent('click_upgrade_cta', { plan: 'lifetime' })}
                style={{
                  display: 'block',
                  padding: '14px 0',
                  borderRadius: tokens.radius.md,
                  background: 'var(--color-founding-accent)',
                  textAlign: 'center',
                  color: 'var(--color-on-founding)',
                  textDecoration: 'none',
                  fontWeight: 700,
                  fontSize: 15,
                  marginTop: tokens.spacing[6],
                  transition: 'all 0.2s',
                  boxShadow: '0 4px 14px var(--color-founding-accent-shadow)',
                }}
              >
                {resolved(
                  t('pricingGetFoundingAccess'),
                  'pricingGetFoundingAccess',
                  'Get Founding Member Access'
                )}
              </Link>
            )}

            <TrustStrip
              items={[
                resolved(
                  t('pricingTrustSecureCheckout'),
                  'pricingTrustSecureCheckout',
                  'Secure checkout by Stripe'
                ),
                // Money-back guarantee intentionally omitted for Lifetime: the
                // documented 7-day refund covers subscriptions, not the one-time
                // purchase. Don't surface an unverified refund claim.
              ]}
            />
          </div>
        </div>
        {/* Feature Comparison Table */}
        <div style={{ maxWidth: 720, margin: `${tokens.spacing[10]} auto 0`, textAlign: 'left' }}>
          <h2
            style={{
              fontSize: 24,
              fontWeight: 800,
              marginBottom: tokens.spacing[6],
              textAlign: 'center',
            }}
          >
            {resolved(
              t('pricingFeatureComparison'),
              'pricingFeatureComparison',
              'Feature Comparison'
            )}
          </h2>
          <div
            style={{
              borderRadius: tokens.radius.lg,
              border: `1px solid ${tokens.colors.border.primary}`,
              overflowX: 'auto',
            }}
          >
            {/* Header */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 80px 80px',
                minWidth: 360,
                padding: `${tokens.spacing[3]} ${tokens.spacing[5]}`,
                background: tokens.colors.bg.tertiary,
                fontWeight: 700,
                fontSize: 13,
                color: tokens.colors.text.secondary,
              }}
            >
              <span>{resolved(t('pricingFeatureHeader'), 'pricingFeatureHeader', 'Feature')}</span>
              <span style={{ textAlign: 'center' }}>
                {resolved(t('pricingPlanFree'), 'pricingPlanFree', 'Free')}
              </span>
              <span style={{ textAlign: 'center', color: 'var(--color-brand-text)' }}>Pro</span>
            </div>
            {/* Rows — single source of truth: membership-config */}
            {getPricingComparisonData(t).map((row, i) => (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 80px 80px',
                  minWidth: 360,
                  padding: `${tokens.spacing[3]} ${tokens.spacing[5]}`,
                  borderTop: `1px solid ${tokens.colors.border.primary}`,
                  fontSize: 14,
                  color: tokens.colors.text.primary,
                }}
              >
                <span>{row.feature}</span>
                <span
                  style={{
                    textAlign: 'center',
                    color:
                      row.free === false ? tokens.colors.text.tertiary : tokens.colors.text.primary,
                  }}
                >
                  {row.free === true ? (
                    <CheckIcon size={16} color={tokens.colors.accent.success} />
                  ) : row.free === false ? (
                    '—'
                  ) : (
                    <span style={{ fontSize: 12 }}>{row.free}</span>
                  )}
                </span>
                <span style={{ textAlign: 'center' }}>
                  {row.pro === true ? (
                    <CheckIcon size={16} color={tokens.colors.accent.brand} />
                  ) : (
                    '—'
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* What Pro Unlocks */}
        <div style={{ maxWidth: 720, margin: `${tokens.spacing[10]} auto 0`, textAlign: 'left' }}>
          <h2
            style={{
              fontSize: 24,
              fontWeight: 800,
              marginBottom: tokens.spacing[6],
              textAlign: 'center',
            }}
          >
            {resolved(t('pricingProUnlockTitle'), 'pricingProUnlockTitle', 'What Pro unlocks')}
          </h2>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
              gap: tokens.spacing[4],
            }}
          >
            {[
              {
                text: resolved(
                  t('pricingProDetailedAnalytics'),
                  'pricingProDetailedAnalytics',
                  'Detailed trader analytics & score breakdowns'
                ),
              },
              {
                text: resolved(t('pricingProCsvExport'), 'pricingProCsvExport', 'CSV data export'),
              },
              {
                text: resolved(
                  t('pricingProAdvancedFilters'),
                  'pricingProAdvancedFilters',
                  'Advanced multi-condition filters'
                ),
              },
              {
                text: resolved(
                  t('pricingProTraderCompare'),
                  'pricingProTraderCompare',
                  'Side-by-side trader comparison'
                ),
              },
              {
                text: resolved(
                  t('pricingProPriority'),
                  'pricingProPriority',
                  'Priority support & early access to new features'
                ),
              },
            ].map((item) => (
              <div
                key={item.text}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: tokens.spacing[3],
                  padding: `${tokens.spacing[4]} ${tokens.spacing[5]}`,
                  background: tokens.colors.bg.secondary,
                  borderRadius: tokens.radius.lg,
                  border: `1px solid ${tokens.colors.border.primary}`,
                }}
              >
                <CheckIcon size={16} color={tokens.colors.accent.brand} />
                <span style={{ fontSize: 14, color: tokens.colors.text.primary, lineHeight: 1.5 }}>
                  {item.text}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* FAQ Section */}
        <div style={{ maxWidth: 720, margin: `${tokens.spacing[10]} auto`, textAlign: 'left' }}>
          <h2
            style={{
              fontSize: 24,
              fontWeight: 800,
              marginBottom: tokens.spacing[6],
              textAlign: 'center',
            }}
          >
            FAQ
          </h2>
          {getPricingFaqData(t).map((faq, i) => (
            <details
              key={i}
              onToggle={(e) => {
                // Capture `open` synchronously — React nulls out the synthetic
                // event's currentTarget before the setState updater runs, so
                // reading e.currentTarget inside the updater throws (crashes page).
                const isOpen = e.currentTarget.open
                setOpenFaqs((prev) => {
                  const next = new Set(prev)
                  if (isOpen) next.add(i)
                  else next.delete(i)
                  return next
                })
              }}
              style={{
                marginBottom: tokens.spacing[3],
                background: tokens.colors.bg.secondary,
                borderRadius: tokens.radius.lg,
                border: `1px solid ${tokens.colors.border.primary}`,
              }}
            >
              <summary
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: tokens.spacing[3],
                  padding: `${tokens.spacing[4]} ${tokens.spacing[5]}`,
                  fontWeight: 600,
                  fontSize: 15,
                  color: tokens.colors.text.primary,
                  listStyle: 'none',
                  cursor: 'pointer',
                }}
              >
                <span>{faq.q}</span>
                <span
                  aria-hidden="true"
                  style={{
                    flexShrink: 0,
                    display: 'inline-flex',
                    color: tokens.colors.text.secondary,
                    transition: 'transform 0.2s ease',
                    transform: openFaqs.has(i) ? 'rotate(180deg)' : 'rotate(0deg)',
                  }}
                >
                  <ChevronDownIcon size={16} />
                </span>
              </summary>
              <p
                style={{
                  margin: 0,
                  padding: `0 ${tokens.spacing[5]} ${tokens.spacing[4]}`,
                  fontSize: 14,
                  color: tokens.colors.text.secondary,
                  lineHeight: 1.6,
                }}
              >
                {faq.a}
              </p>
            </details>
          ))}
        </div>
      </div>
      {/* MobileBottomNav rendered in root layout */}
    </div>
  )
}
