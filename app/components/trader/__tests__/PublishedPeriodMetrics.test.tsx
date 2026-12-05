import { render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'
import PublishedPeriodMetrics from '../PublishedPeriodMetrics'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

type Entry = TraderFirstScreen['entries'][number]

const t = (key: string) => (en as unknown as Record<string, string>)[key] ?? key

function entry(timeframe: 7 | 30 | 90, overrides: Partial<Entry> = {}): Entry {
  return {
    timeframe,
    rank: 12,
    rankingVisibility: 'verified',
    rankingVisibilityReason: null,
    headlineRoi: 25.5,
    headlinePnl: { value: 1500, currency: 'USDT' },
    headlineWinRate: 61.25,
    extras: { mdd: 18.2 },
    provenance: { source: 'binance_futures', asOf: '2026-12-04T21:00:00.000Z' },
    ...overrides,
  }
}

const cell = (metric: string, period: number) =>
  screen
    .getByTestId('published-period-metrics')
    .querySelector(`[data-metric="${metric}"] [data-period="${period}"]`)

describe('PublishedPeriodMetrics (#954)', () => {
  it('shows the published figures of each period side by side', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        entries={[entry(7, { rank: 3, headlineRoi: -4.2 }), entry(30), entry(90, { rank: 1 })]}
      />
    )

    expect(screen.getByText('Published figures by period')).toBeInTheDocument()
    expect(cell('rank', 7)).toHaveTextContent('#3')
    expect(cell('rank', 90)).toHaveTextContent('#1')
    expect(cell('roi', 7)).toHaveTextContent('-4.2')
    expect(cell('roi', 30)).toHaveTextContent('+25.5')
    expect(cell('pnl', 30)).toHaveTextContent('USDT')
    expect(cell('win', 30)).toHaveTextContent('61.3%')
    expect(cell('mdd', 30)).toHaveTextContent('-18.2%')
  })

  it('shows a dash for a period the trader is not ranked in, never another period’s value', () => {
    render(<PublishedPeriodMetrics t={t} entries={[entry(90)]} />)

    for (const metric of ['rank', 'roi', 'pnl', 'win', 'mdd']) {
      expect(cell(metric, 7)).toHaveTextContent('—')
      expect(cell(metric, 30)).toHaveTextContent('—')
    }
    expect(cell('roi', 90)).toHaveTextContent('+25.5')
  })

  it('does not show the figures of a period whose ranking is not verified', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        entries={[entry(90), entry(30, { rankingVisibility: 'partial', headlineRoi: 999 })]}
      />
    )

    expect(cell('roi', 30)).toHaveTextContent('—')
    expect(screen.getByTestId('published-period-metrics')).not.toHaveTextContent('999')
  })

  it('withholds a PnL that has no verified currency and a missing win rate or drawdown', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        entries={[entry(90, { headlinePnl: null, headlineWinRate: null, extras: {} })]}
      />
    )

    expect(cell('pnl', 90)).toHaveTextContent('—')
    expect(cell('win', 90)).toHaveTextContent('—')
    expect(cell('mdd', 90)).toHaveTextContent('—')
    expect(cell('pnl', 90)).not.toHaveTextContent('$')
  })

  it('shows no figures for a period the trader did not trade in, and says so', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        idleWindows={['7D']}
        entries={[entry(7, { rank: 998, headlineRoi: 0 }), entry(90)]}
      />
    )

    for (const metric of ['rank', 'roi', 'pnl', 'win', 'mdd']) {
      expect(cell(metric, 7)).toHaveTextContent('—')
    }
    const table = screen.getByTestId('published-period-metrics')
    expect(table).not.toHaveTextContent('#998')
    expect(table.querySelector('[data-idle-period="7"]')).toHaveTextContent('No trades')
    expect(table.querySelector('[data-idle-period="90"]')).toBeNull()
    expect(cell('roi', 90)).toHaveTextContent('+25.5')
  })

  it('labels a profitable-days win rate per value and leaves a per-trade one plain', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        entries={[entry(30, { extras: { mdd: 5, win_rate_basis: 'profitable_days' } }), entry(90)]}
      />
    )

    expect(cell('win', 30)?.querySelector('[data-win-rate-basis]')).not.toBeNull()
    expect(cell('win', 90)?.querySelector('[data-win-rate-basis]')).toBeNull()
  })

  it('keeps a tiny positive win rate distinct from zero', () => {
    render(<PublishedPeriodMetrics t={t} entries={[entry(90, { headlineWinRate: 0.04 })]} />)

    expect(cell('win', 90)).toHaveTextContent('<0.1%')
  })

  it('renders nothing without a verified period or before the dictionary has loaded', () => {
    const none = render(
      <PublishedPeriodMetrics t={t} entries={[entry(90, { rankingVisibility: 'unknown' })]} />
    )
    expect(none.container).toBeEmptyDOMElement()
    none.unmount()

    expect(
      render(<PublishedPeriodMetrics t={t} entries={undefined} />).container
    ).toBeEmptyDOMElement()
    expect(
      render(<PublishedPeriodMetrics t={(key) => key} entries={[entry(90)]} />).container
    ).toBeEmptyDOMElement()
  })
})
