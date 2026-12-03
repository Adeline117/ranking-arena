import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

import { BenefitsSection } from '../BenefitsSection'
import { FaqSection } from '../FaqSection'

// #874: the page used four unrelated emoji as icons and a "▼" glyph as the
// FAQ toggle.
describe('claim page polish', () => {
  it('lists the four benefits as text with no emoji characters', () => {
    const { container } = render(<BenefitsSection />)

    for (const key of [
      'claimPageBenefitVerified',
      'claimPageBenefitEdit',
      'claimPageBenefitStandout',
      'claimPageBenefitPriority',
    ]) {
      expect(screen.getByText(key)).toBeInTheDocument()
    }
    expect(container.textContent).not.toMatch(/[☀-➿⭐\u{1F300}-\u{1FAFF}]/u)
  })

  it('opens and closes an answer, announcing the state on the toggle', () => {
    const { container } = render(<FaqSection />)
    const toggle = screen.getByRole('button', { name: 'claimPageFaqWhat' })

    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('claimPageFaqWhatAnswer')).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('claimPageFaqWhatAnswer')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(container.textContent).not.toContain('▼')
  })
})
