import { render, screen } from '@testing-library/react'
import { MetricBadgesGrid } from '../MetricBadgesGrid'
import type { WinRateBasis } from '@/lib/utils/win-rate-basis'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('@/app/components/ranking/AntiGamingBadge', () => ({
  __esModule: true,
  default: () => null,
}))

function grid(winRate: number | undefined, winRateBasis?: WinRateBasis | null) {
  return (
    <MetricBadgesGrid
      sharpeRatio={undefined}
      maxDrawdown={undefined}
      winRate={winRate}
      winRateBasis={winRateBasis}
      winningPositions={undefined}
      totalPositions={undefined}
      sortinoRatio={undefined}
      calmarRatio={undefined}
      alpha={undefined}
      tradesCount={undefined}
      avgHoldingTimeHours={undefined}
      isVisible
    />
  )
}

// #630: OKX win rate is the share of profitable days, not of trades.
describe('MetricBadgesGrid win-rate basis', () => {
  it('qualifies the label and explains the basis in the tooltip', () => {
    render(grid(48.84, 'profitable_days'))
    const badge = screen.getByText('winRateShort winRateBasisProfitableDaysShort').parentElement!
    expect(badge).toHaveAttribute('title', 'winRateBasisProfitableDaysTooltip')
    expect(badge).toHaveTextContent('48.8%')
  })

  it.each([undefined, null])('keeps the per-trade label and tooltip for basis %p', (basis) => {
    render(grid(48.84, basis))
    const badge = screen.getByText('winRateShort').parentElement!
    expect(badge).toHaveAttribute('title', 'winRateTooltip')
  })

  it('does not qualify a missing win rate', () => {
    render(grid(undefined, 'profitable_days'))
    const badge = screen.getByText('winRateShort').parentElement!
    expect(badge).toHaveAttribute('title', 'winRateNotAvailable')
  })
})
