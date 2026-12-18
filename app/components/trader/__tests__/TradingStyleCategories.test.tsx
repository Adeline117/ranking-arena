import { render, screen, within } from '@testing-library/react'
import en from '@/lib/i18n/en'
import TradingStyleCategories, { tradingStyleCategoriesOf } from '../TradingStyleCategories'
import type { TraderFirstScreen } from '@/lib/data/serving/types'

type Entry = TraderFirstScreen['entries'][number]

const t = (key: string) => (en as unknown as Record<string, string>)[key] ?? key

function entry(
  timeframe: 7 | 30 | 90,
  extras: Record<string, unknown>,
  asOf: string,
  source = 'gate_futures'
): Entry {
  return {
    timeframe,
    rank: 1,
    rankingVisibility: 'verified',
    rankingVisibilityReason: null,
    headlineRoi: 10,
    headlinePnl: null,
    headlineWinRate: null,
    extras,
    provenance: { source, asOf },
  }
}

const CATEGORY_KEYS = [
  'styleCategoryTitle',
  'styleCategoryBasis',
  'styleCategoryScoreNote',
  'styleCategoryIntraday',
  'styleCategoryShortTerm',
  'styleCategorySwing',
  'styleCategoryHighFrequency',
  'styleCategoryHighLeverage',
  'styleCategoryLowLeverage',
  'styleCategoryConservative',
  'styleCategoryAggressive',
]

describe('TradingStyleCategories (#1621 option B)', () => {
  it('renders our categories, each citing the exchange labels it came from', () => {
    render(
      <TradingStyleCategories
        t={t}
        entries={[
          entry(
            90,
            { exchange_style_labels: ['长线', '高频', '激进', '重仓博弈', '涨粉之星'] },
            '2026-12-17T00:00:00Z'
          ),
        ]}
      />
    )

    const group = screen.getByTestId('trading-style-categories')
    expect(group).toHaveTextContent('Trading style')
    const items = within(group).getAllByRole('listitem')
    // 长线 has no category; 涨粉之星 is not a style. Raw labels are never chips.
    expect(items.map((li) => li.textContent)).toEqual(['High-frequency', 'Aggressive'])
    expect(items[1]).toHaveAttribute(
      'title',
      "Grouped from the exchange's tags: 激进 / 重仓博弈\nDoes not affect the Arena Score."
    )
    expect(group).not.toHaveTextContent('重仓博弈')
  })

  it('categorizes with the vocabulary of the entry’s source', () => {
    // MEXC "Conservative" is its low-leverage tier; XT "conservative" is risk.
    const mexc = tradingStyleCategoriesOf([
      entry(
        90,
        { exchange_style_labels: ['Conservative'] },
        '2026-12-17T00:00:00Z',
        'mexc_futures'
      ),
    ])
    const xt = tradingStyleCategoriesOf([
      entry(90, { exchange_style_labels: ['conservative'] }, '2026-12-17T00:00:00Z', 'xt_futures'),
    ])
    expect(mexc.map((c) => c.category)).toEqual(['low_leverage'])
    expect(xt.map((c) => c.category)).toEqual(['conservative'])
  })

  it('renders nothing when no category is present', () => {
    const { container, rerender } = render(<TradingStyleCategories t={t} entries={[]} />)
    expect(container).toBeEmptyDOMElement()
    rerender(
      <TradingStyleCategories
        t={t}
        entries={[
          entry(
            90,
            { exchange_style_labels: ['Short term', 'Long term'] },
            '2026-12-17T00:00:00Z',
            'xt_futures'
          ),
        ]}
      />
    )
    expect(container).toBeEmptyDOMElement()
    rerender(
      <TradingStyleCategories
        t={t}
        entries={[
          entry(90, { exchange_style_labels: ['短线'] }, '2026-12-17T00:00:00Z', 'bitget_futures'),
        ]}
      />
    )
    expect(container).toBeEmptyDOMElement()
    rerender(<TradingStyleCategories t={t} entries={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('waits for the copy rather than print a bare key', () => {
    const bare = (key: string) => (key.startsWith('styleCategory') ? key : t(key))
    const { container } = render(
      <TradingStyleCategories
        t={bare}
        entries={[entry(90, { exchange_style_labels: ['短线'] }, '2026-12-17T00:00:00Z')]}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('takes the labels of the most recently captured period', () => {
    expect(
      tradingStyleCategoriesOf([
        entry(7, { exchange_style_labels: ['保守'] }, '2026-12-15T00:00:00Z'),
        entry(30, {}, '2026-12-18T00:00:00Z'),
        entry(90, { exchange_style_labels: ['激进', 7, ''] }, '2026-12-17T00:00:00Z'),
      ]).map((c) => c.category)
    ).toEqual(['aggressive'])
  })

  it('renders Bitget/HTX profile labels when the board rows carry none', () => {
    render(
      <TradingStyleCategories
        t={t}
        entries={[entry(90, {}, '2026-12-17T00:00:00Z', 'htx_futures')]}
        profileStyleLabels={{
          source: 'htx_futures',
          labels: ['Short-term', 'Momentum', 'Prudent'],
        }}
      />
    )

    const items = within(screen.getByTestId('trading-style-categories')).getAllByRole('listitem')
    // Momentum is a strategy, not one of our dimensions.
    expect(items.map((li) => li.textContent)).toEqual(['Short-term', 'Conservative'])
    expect(items[1]).toHaveAttribute(
      'title',
      "Grouped from the exchange's tags: Prudent\nDoes not affect the Arena Score."
    )
  })

  it('categorizes profile labels with their source and prefers board labels', () => {
    expect(
      tradingStyleCategoriesOf([], { source: 'bitget_cfd', labels: ['超短线', '多元专家'] }).map(
        (c) => c.category
      )
    ).toEqual(['short_term'])
    // The same text under a board-label source's vocabulary is not guessed at.
    expect(tradingStyleCategoriesOf([], { source: 'gate_futures', labels: ['超短线'] })).toEqual([])
    expect(
      tradingStyleCategoriesOf(
        [entry(90, { exchange_style_labels: ['保守'] }, '2026-12-17T00:00:00Z')],
        {
          source: 'htx_futures',
          labels: ['Short-term'],
        }
      ).map((c) => c.category)
    ).toEqual(['conservative'])
  })

  it('renders nothing for profile labels without a category', () => {
    const { container } = render(
      <TradingStyleCategories
        t={t}
        entries={[]}
        profileStyleLabels={{ source: 'bitget_futures', labels: ['多元专家'] }}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it.each(['zh', 'ja', 'ko', 'en'] as const)('has the copy in %s', async (locale) => {
    const dict = (await import(`@/lib/i18n/${locale}`)).default as Record<string, string>
    for (const key of CATEGORY_KEYS) {
      expect(typeof dict[key]).toBe('string')
      expect(dict[key].length).toBeGreaterThan(0)
    }
    expect(dict.styleCategoryBasis).toContain('{labels}')
    expect(dict.styleCategoryScoreNote).toContain('Arena')
    expect(dict.exchangeStyleLabelsTitle).toBeUndefined()
  })
})
