import { render, screen } from '@testing-library/react'

const mockCheckout = jest.fn()
jest.mock('@/lib/hooks/useApiCheckout', () => ({
  useApiCheckout: () => ({ checkout: mockCheckout, isLoading: false, error: null }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}))

import { ApiPricingSection } from '../ApiPricingSection'

describe('ApiPricingSection', () => {
  it('names paid tiers distinctly from consumer Pro and marks API Pro as coming soon', () => {
    render(<ApiPricingSection starterCheckoutReady />)
    expect(screen.getByText('apiPlanStarterName')).toBeInTheDocument()
    expect(screen.getByText('apiPlanProName')).toBeInTheDocument()
    const soon = screen.getByRole('button', { name: 'comingSoon' })
    expect(soon).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'apiPlanProCta' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'apiPlanStarterCta' })).toBeEnabled()
  })

  it('shows API Starter as coming soon when checkout is not ready (#776)', () => {
    render(<ApiPricingSection starterCheckoutReady={false} />)
    expect(screen.queryByRole('button', { name: 'apiPlanStarterCta' })).not.toBeInTheDocument()
    const soon = screen.getAllByRole('button', { name: 'comingSoon' })
    expect(soon).toHaveLength(2)
    for (const b of soon) expect(b).toBeDisabled()
    expect(screen.getByText('paymentSystemComingSoon')).toBeInTheDocument()
    expect(mockCheckout).not.toHaveBeenCalled()
  })
})
