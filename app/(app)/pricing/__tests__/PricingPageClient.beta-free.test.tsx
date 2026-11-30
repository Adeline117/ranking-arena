import { render, screen } from '@testing-library/react'

// PRO_FREE_PROMO 开启:定价页只讲「Beta 期间全部功能免费」,不出现结账/试用/
// 退款/锁定价格等此刻无法兑现的承诺(#695)。
jest.mock('@/lib/types/premium', () => ({
  ...jest.requireActual('@/lib/types/premium'),
  PRO_FREE_PROMO: true,
}))

jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({ email: null, userId: null, getAuthHeadersAsync: undefined }),
}))
const mockDirectCheckout = jest.fn()
jest.mock('@/lib/hooks/useDirectCheckout', () => ({
  useDirectCheckout: () => ({
    checkout: mockDirectCheckout,
    isLoading: false,
    error: null,
    alreadySubscribed: false,
  }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))
jest.mock('@/lib/hooks/useProductFacts', () => ({
  useProductFacts: () => ({ sourceBoardCount: 44, leaderboardRefreshLabel: '2h' }),
}))
jest.mock('@/lib/analytics/track', () => ({ trackEvent: jest.fn() }))

import PricingPageClient from '../PricingPageClient'

describe('PricingPageClient during the beta free promotion', () => {
  it('leads with free access and routes the primary CTA to the rankings', () => {
    render(<PricingPageClient paymentsReady={false} lifetimeCheckoutReady={false} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Every feature is free during beta'
    )
    expect(screen.getByRole('link', { name: 'Use every feature for free' })).toHaveAttribute(
      'href',
      '/rankings'
    )
    expect(screen.getByTestId('pricing-post-launch')).toHaveTextContent(
      'Planned prices after launch'
    )
  })

  it('makes no checkout, trial, refund or price-lock promise', () => {
    const { container } = render(
      <PricingPageClient paymentsReady={true} lifetimeCheckoutReady={true} />
    )
    const text = container.textContent ?? ''
    expect(text).not.toMatch(/money-back|Cancel anytime|Secure checkout|Free Trial|lock/i)
    expect(text).not.toContain('Payment system coming soon')
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(container.querySelector('a[href^="/login"]')).toBeNull()
  })
})
