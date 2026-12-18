/**
 * Launch scope (#1594): with the checkout flag off the pricing page stays
 * readable but offers no control that starts a purchase or a trial, even when
 * the Stripe runtime itself reports ready.
 */
import { render, screen, waitFor } from '@testing-library/react'

jest.mock('@/lib/types/premium', () => ({
  ...jest.requireActual('@/lib/types/premium'),
  PRO_FREE_PROMO: false,
}))

const mockFeatures = { social: false, claim: false, checkout: false }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))

const mockAuthSession = {
  email: null as string | null,
  userId: null as string | null,
  getAuthHeadersAsync: undefined as (() => Promise<Record<string, string>>) | undefined,
}
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => mockAuthSession,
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
  useProductFacts: () => ({ sourceBoardCount: 44 }),
}))
jest.mock('@/lib/analytics/track', () => ({ trackEvent: jest.fn() }))

import PricingPageClient from '../PricingPageClient'

const COMING_SOON = 'Payment system coming soon'
const PURCHASE_BUTTONS = ['Upgrade to Pro', 'Start 7-Day Free Trial', 'Get Founding Member Access']

function signInAsFreeViewer() {
  mockAuthSession.email = 'viewer@example.com'
  mockAuthSession.userId = 'user-1'
  mockAuthSession.getAuthHeadersAsync = async () => ({ Authorization: 'Bearer t' })
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ subscription: { tier: 'free' } }),
  })) as unknown as typeof fetch
}

describe('PricingPageClient and the checkout flag', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    window.sessionStorage.clear()
    window.history.replaceState({}, '', '/pricing')
    mockAuthSession.email = null
    mockAuthSession.userId = null
    mockAuthSession.getAuthHeadersAsync = undefined
  })

  it('renders no purchase button for a signed-in Free viewer while checkout is off', async () => {
    mockFeatures.checkout = false
    signInAsFreeViewer()

    render(<PricingPageClient paymentsReady lifetimeCheckoutReady />)
    await waitFor(() => expect(screen.getByText('Current Plan')).toBeInTheDocument())

    for (const name of PURCHASE_BUTTONS) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    const closed = screen.getAllByRole('button', { name: COMING_SOON })
    expect(closed).toHaveLength(2)
    closed.forEach((button) => expect(button).toBeDisabled())
    expect(mockDirectCheckout).not.toHaveBeenCalled()
  })

  it('carries no purchase intent through login for an anonymous viewer while checkout is off', () => {
    mockFeatures.checkout = false

    const { container } = render(<PricingPageClient paymentsReady lifetimeCheckoutReady />)

    const hrefs = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a[href^="/login?returnUrl="]')
    ).map((link) => link.getAttribute('href') ?? '')
    expect(hrefs.some((href) => /plan%3D(pro|trial|lifetime)/.test(href))).toBe(false)
    expect(screen.getAllByRole('button', { name: COMING_SOON })).toHaveLength(2)
  })

  it('renders the purchase buttons again while checkout is on', async () => {
    mockFeatures.checkout = true
    signInAsFreeViewer()

    render(<PricingPageClient paymentsReady lifetimeCheckoutReady />)
    await waitFor(() => expect(screen.getByText('Current Plan')).toBeInTheDocument())

    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Start 7-Day Free Trial' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: COMING_SOON })).not.toBeInTheDocument()
  })
})
