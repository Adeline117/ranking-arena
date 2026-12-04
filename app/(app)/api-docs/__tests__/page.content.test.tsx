import React from 'react'
import { render, screen, within } from '@testing-library/react'

let stripeReady = false

jest.mock('@/lib/stripe', () => ({
  isStripePaymentRuntimeReady: () => stripeReady,
  STRIPE_API_PRICE_IDS: { starter: 'price_starter' },
}))
jest.mock('@/lib/i18n/server', () => ({
  getServerTranslation: async () => ({ t: (key: string) => key }),
}))
jest.mock('@/lib/data/hero-stats', () => ({
  getHeroStats: async () => ({ sourceBoardCount: 20, traderCount: 100, isDefault: false }),
}))
jest.mock('../ApiPricingSection', () => ({ ApiPricingSection: () => null }))

import ApiDocsPage from '../page'

async function renderPage() {
  render((await ApiDocsPage()) as React.ReactElement)
}

function endpointCard(name: string): HTMLElement {
  return screen.getByRole('heading', { level: 3, name }).closest('[id^="endpoint-"]') as HTMLElement
}

// #874: leftovers on the API docs page.
describe('API docs content', () => {
  beforeEach(() => {
    stripeReady = false
  })

  it('does not document the history endpoint while it only returns an error', async () => {
    await renderPage()

    expect(screen.queryByRole('heading', { level: 3, name: 'History' })).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('TRADER_HISTORY_NOT_PUBLISHED')
    expect(document.body.textContent).not.toContain('endpoint=history')
    // The endpoints that do work are still documented.
    for (const name of ['Rankings', 'Trader Detail', 'Search', 'Platforms', 'Bulk']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeInTheDocument()
    }
  })

  it('shows no parameters block for an endpoint that takes none', async () => {
    await renderPage()

    expect(within(endpointCard('Platforms')).queryByText('apiDocsParameters')).toBeNull()
    expect(within(endpointCard('Rankings')).getByText('apiDocsParameters')).toBeInTheDocument()
    expect(within(endpointCard('Rankings')).getByText('offset')).toBeInTheDocument()
  })

  it('lists only the free tier in the rate limits while no paid tier can be bought', async () => {
    await renderPage()

    expect(screen.getByText('apiPlanFreeLimits')).toBeInTheDocument()
    expect(screen.queryByText('apiPlanStarterName')).not.toBeInTheDocument()
    expect(screen.queryByText('apiPlanProName')).not.toBeInTheDocument()
  })

  it('lists the starter tier once its checkout is ready, and never the unreleased pro tier', async () => {
    stripeReady = true
    await renderPage()

    expect(screen.getByText('apiPlanStarterName')).toBeInTheDocument()
    expect(screen.getByText('apiPlanStarterLimits')).toBeInTheDocument()
    expect(screen.queryByText('apiPlanProName')).not.toBeInTheDocument()
  })

  // #906: a sample "total" read like the site's trader count. Page examples
  // show has_more; only the platform list, whose total is its own length, keeps one.
  it('shows no sample total that could be read as the number of traders on the site', async () => {
    await renderPage()

    for (const name of ['Rankings', 'Search', 'Bulk']) {
      expect(endpointCard(name).textContent).not.toMatch(/"total"/)
    }
    expect(endpointCard('Rankings').textContent).toContain('"has_more": true')
    expect(endpointCard('Platforms').textContent).toContain('"total": 2')
  })

  it('wraps a long curl example instead of cutting it at the card edge', async () => {
    await renderPage()

    const curl = within(endpointCard('Rankings')).getByText(/^curl /)
    expect(curl).toHaveStyle({ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' })
  })
})
