import { Metadata } from 'next'
import { BASE_URL } from '@/lib/constants/urls'
import { PRICING } from '@/lib/config/pricing'

export const metadata: Metadata = {
  title: 'Arena Pro',
  description: `Upgrade to Arena Pro for advanced analytics, unlimited comparison tools, enhanced filters, and 1-year historical performance data. Flexible plans starting from $${PRICING.monthly.price}/month. Limited Founding Member Lifetime access available at $${PRICING.lifetime.price}.`,
  alternates: {
    canonical: `${BASE_URL}/pricing`,
  },
  keywords: [
    'Arena Pro',
    'crypto trader tools',
    'copy trading premium',
    'trader analytics',
    'trader comparison',
    'Arena pricing',
  ],
  openGraph: {
    title: 'Arena Pro',
    description: `Upgrade to Arena Pro — advanced analytics, enhanced filters, and unlimited comparisons. Starting at $${PRICING.monthly.price}/month.`,
    url: `${BASE_URL}/pricing`,
    siteName: 'Arena',
    type: 'website',
    images: [{ url: `${BASE_URL}/og-image.png`, width: 1200, height: 630, alt: 'Arena Pro' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Arena Pro',
    description: `Upgrade to Arena Pro — advanced analytics, enhanced filters, and unlimited comparisons. Starting at $${PRICING.monthly.price}/month.`,
    images: [`${BASE_URL}/og-image.png`],
    creator: '@arenafi',
  },
}

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
