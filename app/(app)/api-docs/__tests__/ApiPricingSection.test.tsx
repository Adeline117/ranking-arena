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
  it('lists only Free and a purchasable API Starter — no coming-soon cards (#820)', () => {
    render(<ApiPricingSection starterCheckoutReady />)
    expect(screen.getByText('apiPlanStarterName')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'apiPlanStarterCta' })).toBeEnabled()
    // API Pro is not open yet, so it is not listed at all.
    expect(screen.queryByText('apiPlanProName')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'comingSoon' })).not.toBeInTheDocument()
  })

  it('hides the whole pricing block when API Starter checkout is not ready (#776, #820)', () => {
    const { container } = render(<ApiPricingSection starterCheckoutReady={false} />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'apiPlanStarterCta' })).not.toBeInTheDocument()
    expect(mockCheckout).not.toHaveBeenCalled()
  })
})
