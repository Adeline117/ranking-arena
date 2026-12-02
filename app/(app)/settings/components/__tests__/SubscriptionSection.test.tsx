import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'

const mockGetAuthHeadersAsync = jest.fn().mockResolvedValue({ Authorization: 'Bearer token' })

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({
    authChecked: true,
    viewerKey: 'user:user-1',
    sessionGeneration: 1,
    userId: 'user-1',
    getAuthHeadersAsync: mockGetAuthHeadersAsync,
  }),
}))

jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn() },
}))

jest.mock('@/app/components/ui/ErrorState', () => ({
  __esModule: true,
  default: ({ description }: { description: string }) => <div role="alert">{description}</div>,
}))

import { SubscriptionSection } from '../SubscriptionSection'

function mockSubscriptionResponse(response: { ok: boolean; status?: number; body?: unknown }) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.body,
  }) as unknown as typeof fetch
}

describe('SubscriptionSection', () => {
  it('shows a retryable error instead of a free plan when the request fails', async () => {
    mockSubscriptionResponse({ ok: false, status: 500 })
    render(<SubscriptionSection />)
    expect(await screen.findByRole('alert')).toHaveTextContent('loadFailedRetryShort')
    expect(screen.queryByText('changePlan')).not.toBeInTheDocument()
  })

  it('links a viewer without a subscription row to pricing and offers no portal buttons', async () => {
    // The route's synthetic default has no cancelAtPeriodEnd field.
    mockSubscriptionResponse({
      ok: true,
      body: { subscription: { tier: 'pro', status: 'active', autoRenew: false } },
    })
    render(<SubscriptionSection />)
    const link = await screen.findByRole('link', { name: /proViewPlans/ })
    expect(link).toHaveAttribute('href', '/pricing')
    expect(screen.queryByText('changePlan')).not.toBeInTheDocument()
  })

  it('offers Stripe portal management for a persisted subscription row', async () => {
    mockSubscriptionResponse({
      ok: true,
      body: {
        subscription: {
          tier: 'pro',
          status: 'active',
          plan: 'yearly',
          cancelAtPeriodEnd: false,
        },
      },
    })
    render(<SubscriptionSection />)
    await waitFor(() => expect(screen.getByText('changePlan')).toBeInTheDocument())
    expect(screen.getByText('billingHistory')).toBeInTheDocument()
    expect(screen.getByText('cancelSubscription')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /proViewPlans/ })).not.toBeInTheDocument()
  })
})
