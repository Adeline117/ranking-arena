import type { Metadata } from 'next'
import MarketPageClient from './MarketPageClient'
import { BASE_URL } from '@/lib/constants/urls'
import { getSpotSnapshot, type SpotSnapshot } from '@/lib/data/market-spot'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('market-page')

export const revalidate = 60 // ISR: 1 min

export const metadata: Metadata = {
  title: 'Crypto Market Overview | Live Prices, Gainers & Losers',
  description:
    'Real-time crypto market data. Track top gainers, losers, prices, volume, and market cap across 100+ tokens. Updated every minute.',
  alternates: {
    canonical: `${BASE_URL}/market`,
  },
  openGraph: {
    title: 'Crypto Market Overview',
    description:
      'Real-time crypto market data. Track top gainers, losers, prices, volume, and market cap across 100+ tokens.',
    url: `${BASE_URL}/market`,
    siteName: 'Arena',
    type: 'website',
    images: [
      {
        url: `${BASE_URL}/og-image.png`,
        width: 1200,
        height: 630,
        alt: 'Arena - Crypto Market Overview',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Crypto Market Overview',
    description:
      'Real-time crypto market data. Track top gainers, losers, prices, volume, and market cap.',
    images: [`${BASE_URL}/og-image.png`],
    creator: '@arenafi',
  },
}

export default async function MarketPage() {
  // Same cached snapshot GET /api/market/spot serves, so the first screen and
  // the client's refetch read one provider chain and one cache entry.
  const initialSpotSnapshot: SpotSnapshot = await getSpotSnapshot().catch((e: unknown) => {
    logger.error('Spot snapshot unavailable for first screen', {
      error: e instanceof Error ? e.message : String(e),
    })
    return { coins: [], fetchedAt: 0 }
  })
  const hasData = initialSpotSnapshot.coins.length > 0

  return (
    <MarketPageClient
      initialSpotData={initialSpotSnapshot.coins}
      initialSpotDataUpdatedAt={initialSpotSnapshot.fetchedAt}
      initialError={!hasData}
    />
  )
}
