/**
 * The rank card draws ROI / PnL with the site-wide number rule (#826) and the
 * verified-currency rule (#802), so a shared image never disagrees with the page.
 */
import React from 'react'

let mockImageTree: React.ReactNode = null

jest.mock('next/og', () => ({
  ImageResponse: jest.fn().mockImplementation((element: React.ReactNode) => {
    mockImageTree = element
    return { element }
  }),
}))
jest.mock('@/lib/rankings/publication-policy', () => ({
  isPublicRankingSourceAllowed: () => true,
}))
jest.mock('@/lib/rankings/public-response-cache', () => ({
  publicRankingResponseCacheHeaders: () => ({}),
  publicRankingResponseRejectionHeaders: () => ({}),
  redirectToPublicRankingResponseCacheEpoch: () => null,
}))
jest.mock('@/lib/utils/og-verification-proof', () => ({
  verifyOgVerificationProof: async () => false,
}))

import { GET } from '../route'
import { formatROI } from '@/lib/utils/format'

type ElementProps = { children?: React.ReactNode }

function collectText(node: React.ReactNode, found: string[] = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, found)
    return found
  }
  if (typeof node === 'string' || typeof node === 'number') {
    found.push(String(node))
    return found
  }
  if (React.isValidElement(node)) collectText((node.props as ElementProps).children, found)
  return found
}

async function renderCard(query: string) {
  mockImageTree = null
  await GET({
    url: `https://arenafi.org/api/og/rank?name=Top&platform=binance_futures&rank=3&${query}`,
  } as never)
  return collectText(mockImageTree)
}

describe('rank OG card number format', () => {
  it.each([12.5, -3.25, 1234.5, 25_000, -25_000])(
    'draws ROI %p exactly as the page formats it',
    async (roi) => {
      const text = await renderCard(`roi=${roi}`)
      expect(text).toContain(formatROI(roi))
    }
  )

  it('uses the grouped-integer and cap forms, not a local "K%" abbreviation', async () => {
    expect(await renderCard('roi=1234.5')).toContain('+1,235%')
    expect(await renderCard('roi=25000')).toContain('>10K%')
  })

  it('draws a PnL only with a recognised settlement currency, as a unit suffix', async () => {
    const text = await renderCard('roi=12.5&pnl=82200&pnlCurrency=USDT')
    expect(text).toContain('PNL')
    expect(text).toContain('+82.2K USDT')
    expect(text.join('')).not.toContain('$')
  })

  it.each(['pnl=82200', 'pnl=82200&pnlCurrency=BTC', 'pnlCurrency=USDT'])(
    'omits the PnL tile instead of guessing "$" for %s',
    async (query) => {
      const text = await renderCard(`roi=12.5&${query}`)
      expect(text).toContain('+12.5%')
      expect(text).not.toContain('PNL')
      expect(text.join('')).not.toContain('82.2K')
      expect(text.join('')).not.toContain('$')
    }
  )
})
