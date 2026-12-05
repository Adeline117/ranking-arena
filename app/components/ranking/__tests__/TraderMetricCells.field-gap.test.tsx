import { render } from '@testing-library/react'
import { TraderMetricCells } from '../TraderMetricCells'
import type { Trader } from '../RankingTable'

function renderCells(overrides: Partial<Trader>) {
  const trader: Trader = {
    id: 'gap-trader',
    handle: 'Gap Trader',
    source: 'okx_futures',
    roi: 10,
    pnl: 100,
    win_rate: 55,
    max_drawdown: null,
    sharpe_ratio: null,
    followers: 0,
    copiers: 12,
    trades_count: null,
    arena_score: 50,
    ...overrides,
  }
  return render(
    <div>
      <TraderMetricCells
        trader={trader}
        rank={4}
        language="en"
        getPnLTooltipFn={() => ''}
        t={(key) => key}
      />
    </div>
  ).container
}

const cell = (container: HTMLElement, column: string) =>
  container.querySelector(`.col-${column}`) as HTMLElement

describe('TraderMetricCells: a blank the exchange itself explains (#954)', () => {
  it('labels fields the exchange never publishes instead of leaving a dash', () => {
    const container = renderCells({})

    for (const column of ['mdd', 'sharpe', 'trades']) {
      const label = cell(container, column).querySelector('[data-field-gap="not_provided"]')
      expect(label).toHaveTextContent('fieldNotProvidedShort')
      expect(label).toHaveAttribute('title', 'fieldNotProvidedBySourceTip')
      expect(cell(container, column)).not.toHaveTextContent('—')
    }
  })

  it('says "no period" where the exchange shows a single lifetime value', () => {
    const container = renderCells({ source: 'binance_spot', win_rate: null, max_drawdown: 8 })
    const label = cell(container, 'winrate').querySelector('[data-field-gap="not_per_window"]')

    expect(label).toHaveTextContent('fieldNotPerWindowShort')
    expect(label).toHaveAttribute('title', 'fieldNotPerWindowBySourceTip')
  })

  it('keeps a plain dash for a gap and never blames the exchange for it', () => {
    // binance_futures publishes drawdown and trade counts: missing ones are ours.
    const container = renderCells({ source: 'binance_futures' })

    for (const column of ['mdd', 'trades']) {
      expect(cell(container, column)).toHaveTextContent('—')
      expect(cell(container, column).querySelector('[data-field-gap]')).toBeNull()
    }
    const title = cell(container, 'mdd').querySelector('[title]')?.getAttribute('title') ?? ''
    expect(title).not.toMatch(/exchange/i)
  })

  it('keeps a plain dash for an unassessed platform', () => {
    const container = renderCells({ source: 'not_assessed' })

    expect(cell(container, 'mdd')).toHaveTextContent('—')
    expect(container.querySelector('[data-field-gap]')).toBeNull()
  })

  it('never labels a value that is shown', () => {
    const container = renderCells({ max_drawdown: 9 })

    expect(cell(container, 'mdd')).toHaveTextContent('-9.0%')
    expect(cell(container, 'mdd').querySelector('[data-field-gap]')).toBeNull()
  })

  it('explains a refused value as refused, not as "not provided"', () => {
    // okx_futures has no drawdown; a contradiction flag still wins.
    const container = renderCells({ mdd_contradiction: true } as Partial<Trader>)

    expect(cell(container, 'mdd')).toHaveTextContent('—')
    expect(cell(container, 'mdd').querySelector('[data-field-gap]')).toBeNull()
  })
})
