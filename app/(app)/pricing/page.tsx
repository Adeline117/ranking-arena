import type { Metadata } from 'next'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { createLogger } from '@/lib/utils/logger'
import { JsonLd } from '@/app/components/Providers/JsonLd'
import PricingPageClient from './PricingPageClient'
import { BASE_URL } from '@/lib/constants/urls'
import { PRICING } from '@/lib/config/pricing'
import { isStripePaymentRuntimeReady } from '@/lib/stripe'
import { isLifetimeCheckoutEnabled } from '@/lib/stripe/checkout-availability'

const logger = createLogger('pricing-page')

export const metadata: Metadata = {
  title: 'Pricing',
  description:
    'Arena Pro membership plans - unlock advanced trading analytics and exclusive features.',
  alternates: {
    canonical: `${BASE_URL}/pricing`,
  },
  openGraph: {
    title: 'Pricing — Arena Pro',
    description:
      'Unlock advanced trading analytics and exclusive features with Arena Pro membership.',
    url: `${BASE_URL}/pricing`,
    siteName: 'Arena',
    type: 'website',
    images: [
      { url: `${BASE_URL}/og-image.png`, width: 1200, height: 630, alt: 'Arena Pro Pricing' },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Pricing — Arena Pro',
    description:
      'Unlock advanced trading analytics and exclusive features with Arena Pro membership.',
    images: [`${BASE_URL}/og-image.png`],
    creator: '@arenafi',
  },
}

export const revalidate = 3600 // ISR: refresh lifetime count every hour

async function getLifetimeMemberCount(): Promise<number> {
  try {
    const supabase = getSupabaseAdmin()

    // Query user_profiles for lifetime plan members
    // NOTE: subscriptions table does not have a plan column; pro_plan is stored in user_profiles
    const { count, error } = await supabase
      .from('user_profiles')
      .select('id', { count: 'exact', head: true })
      .eq('pro_plan', 'lifetime')

    if (error) {
      logger.error('[pricing] Failed to fetch lifetime count:', error.message)
      return 0
    }

    return count ?? 0
  } catch (err) {
    logger.error('[pricing] Unexpected error fetching lifetime count:', err)
    return 0
  }
}

export default async function PricingPage() {
  const lifetimeCount = await getLifetimeMemberCount()
  // Server-only readiness probes: only booleans cross to the client, never keys.
  // When not ready, purchase CTAs render "coming soon" instead of hitting a 503.
  const paymentsReady = isStripePaymentRuntimeReady()
  const lifetimeCheckoutReady = paymentsReady && isLifetimeCheckoutEnabled()

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: 'Arena Pro',
    description:
      'Professional crypto trader analytics and ranking platform with advanced filters and score breakdowns.',
    url: `${BASE_URL}/pricing`,
    brand: {
      '@type': 'Organization',
      name: 'Arena',
      url: BASE_URL,
    },
    offers: [
      {
        '@type': 'Offer',
        name: 'Monthly',
        price: String(PRICING.monthly.price),
        priceCurrency: 'USD',
        priceValidUntil: new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0],
        availability: 'https://schema.org/InStock',
        url: `${BASE_URL}/pricing`,
      },
      {
        '@type': 'Offer',
        name: 'Yearly',
        price: String(PRICING.yearly.price),
        priceCurrency: 'USD',
        priceValidUntil: new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0],
        availability: 'https://schema.org/InStock',
        url: `${BASE_URL}/pricing`,
      },
      {
        '@type': 'Offer',
        name: 'Lifetime (Founding Member)',
        price: String(PRICING.lifetime.price),
        priceCurrency: 'USD',
        priceValidUntil: new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0],
        availability: 'https://schema.org/LimitedAvailability',
        url: `${BASE_URL}/pricing`,
      },
    ],
  }

  return (
    <>
      <JsonLd data={jsonLd} />
      <PricingPageClient
        lifetimeCount={lifetimeCount}
        paymentsReady={paymentsReady}
        lifetimeCheckoutReady={lifetimeCheckoutReady}
      />
    </>
  )
}
