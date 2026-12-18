import { render, screen, within } from '@testing-library/react'
import en from '@/lib/i18n/en'
import ExchangeStyleLabels, { exchangeStyleLabelsOf } from '../ExchangeStyleLabels'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

type Entry = TraderFirstScreen['entries'][number]

const t = (key: string) => (en as unknown as Record<string, string>)[key] ?? key

function entry(timeframe: 7 | 30 | 90, extras: Record<string, unknown>, asOf: string): Entry {
  return {
    timeframe,
    rank: 1,
    rankingVisibility: 'verified',
    rankingVisibilityReason: null,
    headlineRoi: 10,
    headlinePnl: null,
    headlineWinRate: null,
    extras,
    provenance: { source: 'gate_futures', asOf },
  }
}

describe('ExchangeStyleLabels (#1621)', () => {
  it('renders the exchange labels as chips, marked as the exchange’s', () => {
    render(
      <ExchangeStyleLabels
        t={t}
        entries={[
          entry(
            90,
            { exchange_style_labels: ['长线', '高频', '重仓博弈'] },
            '2026-12-17T00:00:00Z'
          ),
        ]}
      />
    )

    const group = screen.getByTestId('exchange-style-labels')
    expect(group).toHaveTextContent('Exchange tags')
    const items = within(group).getAllByRole('listitem')
    expect(items.map((li) => li.textContent)).toEqual(['长线', '高频', '重仓博弈'])
    expect(items[0]).toHaveAttribute('title', en.exchangeStyleLabelsNote)
    expect(en.exchangeStyleLabelsNote).toContain('not Arena')
    expect(within(group).getByRole('list')).toHaveAttribute(
      'aria-label',
      `Exchange tags: ${en.exchangeStyleLabelsNote}`
    )
  })

  it('renders nothing without labels', () => {
    const { container, rerender } = render(<ExchangeStyleLabels t={t} entries={[]} />)
    expect(container).toBeEmptyDOMElement()
    rerender(
      <ExchangeStyleLabels
        t={t}
        entries={[entry(90, { mdd: 12, exchange_style_labels: [] }, '2026-12-17T00:00:00Z')]}
      />
    )
    expect(container).toBeEmptyDOMElement()
    rerender(<ExchangeStyleLabels t={t} entries={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('waits for the copy rather than print a bare key', () => {
    const bare = (key: string) => (key.startsWith('exchangeStyleLabels') ? key : t(key))
    const { container } = render(
      <ExchangeStyleLabels
        t={bare}
        entries={[entry(90, { exchange_style_labels: ['Short term'] }, '2026-12-17T00:00:00Z')]}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('takes the labels of the most recently captured period', () => {
    expect(
      exchangeStyleLabelsOf([
        entry(7, { exchange_style_labels: ['Old'] }, '2026-12-15T00:00:00Z'),
        entry(30, {}, '2026-12-18T00:00:00Z'),
        entry(90, { exchange_style_labels: ['New', 7, ''] }, '2026-12-17T00:00:00Z'),
      ])
    ).toEqual(['New'])
  })

  it.each(['zh', 'ja', 'ko', 'en'] as const)('has the copy in %s', async (locale) => {
    const dict = (await import(`@/lib/i18n/${locale}`)).default as Record<string, string>
    expect(typeof dict.exchangeStyleLabelsTitle).toBe('string')
    expect(dict.exchangeStyleLabelsTitle.length).toBeGreaterThan(0)
    expect(dict.exchangeStyleLabelsNote).toContain('Arena')
  })
})
