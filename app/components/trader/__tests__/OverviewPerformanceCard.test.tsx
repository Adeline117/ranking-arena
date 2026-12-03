import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import OverviewPerformanceCard from '../OverviewPerformanceCard'
import { usePeriodStore } from '@/lib/stores/periodStore'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

jest.mock('../performance/PeriodSelector', () => ({
  PeriodSelector: ({
    period,
    onPeriodChange,
  }: {
    period: '7D' | '30D' | '90D'
    onPeriodChange: (period: '7D' | '30D' | '90D') => void
  }) => (
    <div>
      {(['7D', '30D', '90D'] as const).map((candidate) => (
        <button
          key={candidate}
          aria-label={`${candidate} period`}
          aria-pressed={period === candidate}
          onClick={() => onPeriodChange(candidate)}
        >
          {candidate}
        </button>
      ))}
    </div>
  ),
}))

jest.mock('../performance/HeroMetrics', () => ({
  HeroMetrics: ({
    pnl,
    pnlCurrency,
    pnlDisclosure,
  }: {
    pnl?: number
    pnlCurrency?: string | null
    pnlDisclosure?: { windowDurationDays: number }
  }) => (
    <output
      data-testid="period-pnl"
      data-window={pnlDisclosure?.windowDurationDays}
      data-currency={pnlCurrency ?? 'none'}
    >
      {pnl}
    </output>
  ),
}))
jest.mock('../performance/MetricBadgesGrid', () => ({ MetricBadgesGrid: () => null }))
jest.mock('../performance/ScoreBreakdownSection', () => ({
  ScoreBreakdownSection: ({
    periodProfitabilityScore,
    periodRiskControlScore,
    scoreConfidence,
  }: {
    periodProfitabilityScore?: number
    periodRiskControlScore?: number
    scoreConfidence?: string | null
  }) => (
    <output
      data-testid="period-scores"
      data-profitability={
        periodProfitabilityScore == null ? 'unknown' : String(periodProfitabilityScore)
      }
      data-risk={periodRiskControlScore == null ? 'unknown' : String(periodRiskControlScore)}
      data-confidence={scoreConfidence ?? 'unknown'}
    />
  ),
}))

describe('OverviewPerformanceCard period switching', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    usePeriodStore.setState({ period: '90D' })
  })

  afterEach(() => {
    cleanup()
    jest.clearAllTimers()
    jest.useRealTimers()
    usePeriodStore.setState({ period: '90D' })
  })

  const performance = {
    pnl: 900,
    pnl_30d: 300,
    pnl_7d: 70,
    pnlDisclosures: {
      '30D': {
        kind: 'gmx_realized_net_completed_utc_days' as const,
        windowFrom: 1,
        windowTo: 2,
        windowDurationDays: 30 as const,
      },
      '90D': {
        kind: 'gmx_realized_net_completed_utc_days' as const,
        windowFrom: 1,
        windowTo: 2,
        windowDurationDays: 90 as const,
      },
    },
  }

  it('honors the latest click in a rapid 90D to 30D to 90D sequence', () => {
    render(<OverviewPerformanceCard performance={performance} />)

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))
    fireEvent.click(screen.getByRole('button', { name: '90D period' }))

    act(() => jest.advanceTimersByTime(200))

    expect(usePeriodStore.getState().period).toBe('90D')
    expect(screen.getByRole('button', { name: '90D period' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByTestId('period-pnl')).toHaveTextContent('900')
    expect(screen.getByTestId('period-pnl')).toHaveAttribute('data-window', '90')
  })

  it('shows an empty 90D tab instead of 30D numbers when the trader has no 90D row', () => {
    // A 30D-only trader: the reader falls back so `pnl` holds the 30D value.
    render(
      <OverviewPerformanceCard performance={{ pnl: 300, pnl_30d: 300, has_period_90d: false }} />
    )
    expect(screen.getByTestId('period-pnl')).toHaveTextContent('')

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))
    act(() => jest.advanceTimersByTime(200))
    expect(screen.getByTestId('period-pnl')).toHaveTextContent('300')
  })

  it('labels each period PnL with the currency verified for that period only (#870)', () => {
    render(
      <OverviewPerformanceCard
        performance={{
          pnl: 900,
          pnl_currency: 'USDT',
          pnl_30d: 300,
          pnl_currency_30d: null,
          pnl_7d: 70,
          pnl_currency_7d: 'USDC',
        }}
      />
    )
    expect(screen.getByTestId('period-pnl')).toHaveAttribute('data-currency', 'USDT')

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))
    act(() => jest.advanceTimersByTime(200))
    // The 90D currency never labels a 30D amount.
    expect(screen.getByTestId('period-pnl')).toHaveTextContent('300')
    expect(screen.getByTestId('period-pnl')).toHaveAttribute('data-currency', 'none')

    fireEvent.click(screen.getByRole('button', { name: '7D period' }))
    act(() => jest.advanceTimersByTime(200))
    expect(screen.getByTestId('period-pnl')).toHaveAttribute('data-currency', 'USDC')
  })

  it('never carries the fallback row currency into a 90D tab without a 90D row', () => {
    render(
      <OverviewPerformanceCard
        performance={{ pnl: 300, pnl_currency: 'USDT', pnl_30d: 300, has_period_90d: false }}
      />
    )
    expect(screen.getByTestId('period-pnl')).toHaveAttribute('data-currency', 'none')
  })

  it('clears pending animation timers when the card unmounts', () => {
    const view = render(<OverviewPerformanceCard performance={performance} />)
    fireEvent.click(screen.getByRole('button', { name: '30D period' }))
    expect(jest.getTimerCount()).toBeGreaterThan(0)

    view.unmount()

    expect(jest.getTimerCount()).toBe(0)
  })

  it('shows the dormant notice only for the selected all-zero activity period', () => {
    render(
      <OverviewPerformanceCard
        performance={{
          roi_90d: 2.46,
          pnl: 19.34,
          win_rate: 32,
          total_positions: 26,
          roi_30d: 0,
          pnl_30d: 0,
          win_rate_30d: undefined,
          total_positions_30d: 0,
        }}
      />
    )

    expect(screen.queryByText('traderDormantForPeriod')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))

    expect(screen.getByText('traderDormantForPeriod')).toBeInTheDocument()
  })

  it('keeps the selected period scores instead of leaking 90D dimensions', () => {
    render(
      <OverviewPerformanceCard
        performance={{
          profitability_score: 88,
          risk_control_score: 77,
          return_score_30d: 0,
          pnl_score_30d: 12,
          score_confidence: 'full',
          score_confidence_30d: 'partial',
        }}
      />
    )

    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-profitability', '88')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-risk', '77')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-confidence', 'full')

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))

    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-profitability', '0')
    // pnl_score is not a risk-control score; there is no 30D risk dimension.
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-risk', 'unknown')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-confidence', 'partial')
  })

  it('shows unknown under 90D when the trader has no 90D row instead of primary-period values', () => {
    render(
      <OverviewPerformanceCard
        performance={{
          // bridge contract: 90D-native fields are explicit null without a 90D row
          roi_90d: null,
          arena_score_90d: null,
          // primary period (30D fallback) values — must not appear under 90D
          pnl: 500,
          win_rate: 60,
          profitability_score: 80,
          risk_control_score: 70,
          pnl_30d: 500,
        }}
      />
    )
    expect(screen.getByTestId('period-pnl')).toBeEmptyDOMElement()
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-profitability', 'unknown')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-risk', 'unknown')

    fireEvent.click(screen.getByRole('button', { name: '30D period' }))
    expect(screen.getByTestId('period-pnl')).toHaveTextContent('500')
  })

  it('does not mask an invalid canonical 90D dimension with a legacy score', () => {
    render(
      <OverviewPerformanceCard
        performance={{
          profitability_score: 100.01,
          return_score: 50,
          risk_control_score: Number.NaN,
          pnl_score: 40,
        }}
      />
    )

    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-profitability', 'unknown')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-risk', 'unknown')
  })

  it('never shows pnl_score as the 90D risk-control score', () => {
    render(
      <OverviewPerformanceCard
        performance={{ profitability_score: 30, risk_control_score: null, pnl_score: 40 }}
      />
    )

    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-profitability', '30')
    expect(screen.getByTestId('period-scores')).toHaveAttribute('data-risk', 'unknown')
  })

  it('does not repeat the headline figures when the page shows them above (#847)', () => {
    render(<OverviewPerformanceCard performance={performance} headlineShownAbove />)

    expect(screen.queryByTestId('period-pnl')).not.toBeInTheDocument()
    // The formula disclosure of the 90D PnL is not a repeat and stays.
    expect(screen.getByRole('note', { name: 'gmxRealizedNetPnlSummary' })).toBeInTheDocument()
    expect(screen.getByTestId('period-scores')).toBeInTheDocument()
  })

  it('shows no disclosure block without a disclosed formula (#847)', () => {
    render(<OverviewPerformanceCard performance={{ pnl: 900, roi_90d: 10 }} headlineShownAbove />)

    expect(screen.queryByTestId('headline-disclosures')).not.toBeInTheDocument()
  })
})
