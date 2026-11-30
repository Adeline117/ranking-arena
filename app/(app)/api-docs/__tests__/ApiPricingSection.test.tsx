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
    render(<ApiPricingSection />)
    expect(screen.getByText('apiPlanStarterName')).toBeInTheDocument()
    expect(screen.getByText('apiPlanProName')).toBeInTheDocument()
    const soon = screen.getByRole('button', { name: 'comingSoon' })
    expect(soon).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'apiPlanProCta' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'apiPlanStarterCta' })).toBeEnabled()
  })
})
