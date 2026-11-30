import { render, screen } from '@testing-library/react'
import TraderHeadlineMetrics from '../TraderHeadlineMetrics'

const t = (key: string) => key

function valueOf(metric: string): string | null | undefined {
  return screen.getByTestId('trader-headline-metrics').querySelector(`[data-metric="${metric}"] dd`)
    ?.textContent
}

describe('TraderHeadlineMetrics (#694)', () => {
  it('renders all six cards with whole-number score and window labels', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Bybit"
        windowLabel="90D"
        arenaScore={92.2}
        roi={160.9}
        pnl={2_160_000}
        winRate={61.25}
        maxDrawdown={18.2}
        t={t}
      />
    )
    expect(valueOf('exchange')).toBe('Bybit')
    // Same whole-number score as the homepage row (no "92.2" vs "92").
    expect(valueOf('score')).toBe('92')
    expect(valueOf('roi')).toBe('+160.9%')
    expect(valueOf('pnl')).toBe('+$2.16M')
    expect(valueOf('win')).toBe('61.3%')
    expect(valueOf('mdd')).toBe('-18.2%')
    expect(screen.getByText('roi (90D)')).toBeInTheDocument()
  })

  it('shows "—" for every missing value instead of 0', () => {
    render(
      <TraderHeadlineMetrics
        exchange={null}
        windowLabel="7D"
        arenaScore={null}
        roi={null}
        pnl={null}
        winRate={null}
        maxDrawdown={null}
        t={t}
      />
    )
    for (const metric of ['exchange', 'score', 'roi', 'pnl', 'win', 'mdd']) {
      expect(valueOf(metric)).toBe('—')
    }
  })
})
