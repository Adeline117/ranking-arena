import React from 'react'
import { render, screen } from '@testing-library/react'
import { HeroMetrics } from '../HeroMetrics'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

describe('HeroMetrics', () => {
  it('shows the generic ROI and PnL labels with their tooltips', () => {
    render(<HeroMetrics roi={12} pnl={345} sparklineData={[]} isVisible />)

    expect(screen.getByText('pnl')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'pnlTooltip' })).toBeInTheDocument()
    expect(screen.getByText('roi')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'roiTooltip' })).toBeInTheDocument()
  })

  it('shows the PnL with its verified settlement currency and no "$" (#870)', () => {
    render(<HeroMetrics roi={12} pnl={82_200} pnlCurrency="USDT" sparklineData={[]} isVisible />)

    expect(screen.getByText('+82.2K USDT')).toBeInTheDocument()
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
  })

  it.each([undefined, null, 'BTC'])(
    'withholds the amount and says why when the currency is %p',
    (pnlCurrency) => {
      render(
        <HeroMetrics roi={12} pnl={345} pnlCurrency={pnlCurrency} sparklineData={[]} isVisible />
      )

      expect(screen.getByRole('img', { name: 'pnlCurrencyUnverified' })).toHaveTextContent('—')
      expect(screen.queryByText(/345/)).not.toBeInTheDocument()
      expect(screen.queryByText(/\$/)).not.toBeInTheDocument()
    }
  )
})
