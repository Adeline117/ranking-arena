import React from 'react'
import { render, screen } from '@testing-library/react'
import { HeroMetrics } from '../HeroMetrics'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

describe('HeroMetrics PnL disclosure', () => {
  const disclosure = {
    kind: 'gmx_realized_net_completed_utc_days' as const,
    windowFrom: Date.UTC(2026, 5, 15) / 1000,
    windowTo: Date.UTC(2026, 6, 15) / 1000,
    windowDurationDays: 30 as const,
  }
  const roiDisclosure = {
    kind: 'gmx_realized_net_on_window_max_capital' as const,
    windowFrom: Date.UTC(2026, 5, 15) / 1000,
    windowTo: Date.UTC(2026, 6, 15) / 1000,
    windowDurationDays: 30 as const,
  }

  it('uses the specialized label, tooltip, and cutoff only with a verified contract', () => {
    render(
      <HeroMetrics
        roi={12}
        roiDisclosure={roiDisclosure}
        pnl={345}
        pnlDisclosure={disclosure}
        sparklineData={[]}
        isVisible
      />
    )

    expect(screen.getByText('gmxMaxCapitalRoiLabel')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'gmxMaxCapitalRoiTooltip' })).toBeInTheDocument()
    expect(screen.getByText('gmxRealizedNetPnlLabel')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'gmxRealizedNetPnlTooltip' })).toBeInTheDocument()
    expect(screen.getByRole('note', { name: 'gmxRealizedNetPnlSummary' })).toBeInTheDocument()
    expect(screen.queryByText('pnl')).not.toBeInTheDocument()
  })

  it('keeps generic PnL copy when no verified contract is attached', () => {
    render(<HeroMetrics roi={12} pnl={345} sparklineData={[]} isVisible />)

    expect(screen.getByText('pnl')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'pnlTooltip' })).toBeInTheDocument()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect(screen.queryByText('gmxRealizedNetPnlLabel')).not.toBeInTheDocument()
    expect(screen.getByText('roi')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'roiTooltip' })).toBeInTheDocument()
  })

  it('does not infer the ROI formula from the PnL contract alone', () => {
    render(
      <HeroMetrics roi={12} pnl={345} pnlDisclosure={disclosure} sparklineData={[]} isVisible />
    )

    expect(screen.getByText('roi')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'roiTooltip' })).toBeInTheDocument()
    expect(screen.queryByText('gmxMaxCapitalRoiLabel')).not.toBeInTheDocument()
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
