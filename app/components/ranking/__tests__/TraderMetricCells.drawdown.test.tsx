import { render } from '@testing-library/react'
import { TraderMetricCells } from '../TraderMetricCells'
import type { Trader } from '../RankingTable'

function trader(maxDrawdown: number | null, estimated = false): Trader {
  return {
    id: 'metric-trader',
    handle: 'Metric Trader',
    source: 'bybit',
    roi: 10,
    pnl: 0,
    win_rate: 0,
    max_drawdown: maxDrawdown,
    sharpe_ratio: 0,
    followers: 0,
    copiers: 0,
    trades_count: 1,
    arena_score: 50,
    metrics_estimated: estimated,
  }
}

function renderCells(maxDrawdown: number | null, estimated = false) {
  return render(
    <div>
      <TraderMetricCells
        trader={trader(maxDrawdown, estimated)}
        rank={4}
        language="en"
        getPnLTooltipFn={() => ''}
        t={(key) => key}
      />
    </div>
  )
}

describe('TraderMetricCells drawdown display', () => {
  it('renders an unknown ROI as a dash with no zero-value direction signal', () => {
    const unknown = { ...trader(10), roi: null }
    const { container } = render(
      <div>
        <TraderMetricCells
          trader={unknown}
          rank={1}
          language="en"
          getPnLTooltipFn={() => ''}
          t={(key) => key}
        />
      </div>
    )
    const cell = container.querySelector('.roi-cell')

    expect(cell).toHaveTextContent('—')
    expect(cell).not.toHaveTextContent('▲')
    expect(cell).not.toHaveTextContent('▼')
    expect(cell?.querySelector('[title="ROI unknown"]')).not.toBeNull()
  })

  it.each([
    [0, '0.0%'],
    [0.01, '< 0.1%'],
    [12.34, '-12.3%'],
    [100.01, '—'],
    [null, '—'],
  ])('renders max drawdown %p as %s', (maxDrawdown, expected) => {
    const { container } = renderCells(maxDrawdown)
    const cell = container.querySelector('.col-mdd')

    expect(cell).not.toBeNull()
    expect(cell).toHaveTextContent(expected)
    if (maxDrawdown === 0 || maxDrawdown == null || maxDrawdown > 100) {
      expect(cell).not.toHaveTextContent('▼')
    }
    if (maxDrawdown == null || maxDrawdown > 100) {
      expect(cell!.querySelector('[title]')).not.toBeNull()
    }
  })

  it('says a refused contradictory drawdown was rejected, not "not provided"', () => {
    // mdd_contradiction: the exchange reported 0% drawdown on a losing window,
    // the publisher refused it and the view returns NULL (2026-11-28 live: 21-56 rows).
    const refused = { ...trader(null), pnl: -402.24, mdd_contradiction: true }
    const { container } = render(
      <div>
        <TraderMetricCells
          trader={refused}
          rank={9}
          language="en"
          getPnLTooltipFn={() => ''}
          t={(key) => key}
        />
      </div>
    )
    const cell = container.querySelector('.col-mdd')
    const title = cell?.querySelector('[title]')?.getAttribute('title') ?? ''

    expect(cell).toHaveTextContent('—')
    expect(title).toMatch(/0% drawdown despite a loss/)
    expect(title).not.toMatch(/not available/)
  })

  it('labels estimated drawdown without losing an exact zero', () => {
    const { container } = renderCells(0, true)
    const cell = container.querySelector('.col-mdd')

    expect(cell).toHaveTextContent('~0.0%')
    expect(cell!.querySelector('[title="estimatedFromRoi"]')).not.toBeNull()
    expect(cell).not.toHaveTextContent('▼')
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'renders corrupt copier and trade counts as unknown for %p',
    (count) => {
      const corrupted = {
        ...trader(10),
        // A source that publishes per-window trade counts, so a corrupt one is
        // "unknown" (—) and not the "exchange has no per-period count" label
        // bybit gets (#954).
        source: 'binance_futures',
        followers: count,
        copiers: count,
        trades_count: count,
      }
      const { container } = render(
        <div>
          <TraderMetricCells
            trader={corrupted}
            rank={4}
            language="en"
            getPnLTooltipFn={() => ''}
            t={(key) => key}
          />
        </div>
      )

      expect(container.querySelector('.col-followers')).toHaveTextContent('—')
      expect(container.querySelector('.col-trades')).toHaveTextContent('—')
      expect(container).not.toHaveTextContent('NaN')
      expect(container).not.toHaveTextContent('Infinity')
    }
  )
})

// #630: OKX win rate is a share of profitable days; label it next to the value.
describe('TraderMetricCells win-rate basis', () => {
  function renderWinRate(overrides: Partial<Trader>) {
    return render(
      <div>
        <TraderMetricCells
          trader={{ ...trader(10), win_rate: 48.84, ...overrides }}
          rank={4}
          language="en"
          getPnLTooltipFn={() => ''}
          t={(key) => key}
        />
      </div>
    )
  }

  it('shows the profitable-days qualifier with an explaining tooltip', () => {
    const { container } = renderWinRate({
      source: 'okx_futures',
      win_rate_basis: 'profitable_days',
    })
    const cell = container.querySelector('.col-winrate')!
    expect(cell).toHaveTextContent('48.8%')
    const qualifier = cell.querySelector('[data-win-rate-basis="profitable_days"]')
    expect(qualifier).toHaveTextContent('winRateBasisProfitableDaysShort')
    expect(qualifier).toHaveAttribute('title', 'winRateBasisProfitableDaysTooltip')
  })

  it.each([undefined, null])('adds nothing for the per-trade default (%p)', (basis) => {
    const { container } = renderWinRate({ source: 'okx_futures', win_rate_basis: basis })
    expect(container.querySelector('[data-win-rate-basis]')).toBeNull()
  })
})

// #774: exchange 0s contradicted by the same window's PnL/ROI render as "—".
describe('TraderMetricCells contradictory exchange zeros', () => {
  function renderWith(overrides: Partial<Trader>) {
    return render(
      <div>
        <TraderMetricCells
          trader={{ ...trader(10), ...overrides }}
          rank={4}
          language="en"
          getPnLTooltipFn={() => ''}
          t={(key) => key}
        />
      </div>
    )
  }

  it('hides a 0% win rate on a profitable window behind a dash with an explaining label', () => {
    const { container } = renderWith({ win_rate: 0, pnl: 5120 })
    const cell = container.querySelector('.col-winrate')!
    expect(cell).toHaveTextContent('—')
    expect(cell).not.toHaveTextContent('0.0%')
    const note = cell.querySelector('[title]')!
    expect(note.getAttribute('title')).toMatch(/0% win rate despite a profit/)
    expect(note).toHaveAttribute('aria-label', note.getAttribute('title'))
  })

  it('keeps a 0% win rate on a losing window', () => {
    const { container } = renderWith({ win_rate: 0, pnl: -20 })
    expect(container.querySelector('.col-winrate')).toHaveTextContent('0.0%')
  })

  it('hides a 0% drawdown on a losing window even when the flag is absent', () => {
    const { container } = renderWith({ max_drawdown: 0, pnl: 15, roi: -3.2 })
    const cell = container.querySelector('.col-mdd')!
    expect(cell).toHaveTextContent('—')
    expect(cell).not.toHaveTextContent('0.0%')
    expect(cell.querySelector('[title]')?.getAttribute('title')).toMatch(
      /0% drawdown despite a loss/
    )
  })
})
