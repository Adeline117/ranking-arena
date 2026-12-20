import { render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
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

  describe('a blank the exchange itself explains (#1138)', () => {
    const okx = (timeframe: 7 | 30 | 90, overrides: Partial<Entry> = {}) =>
      entry(timeframe, {
        extras: {},
        provenance: { source: 'okx_futures', asOf: '2026-12-14T09:00:00.000Z' },
        ...overrides,
      })

    it('labels a drawdown the exchange never publishes in every ranked period', () => {
      render(<PublishedPeriodMetrics t={t} platform="okx_futures" entries={[okx(7), okx(90)]} />)

      for (const period of [7, 90]) {
        const label = cell('mdd', period)?.querySelector('[data-field-gap="not_provided"]')
        expect(label).toHaveTextContent('Not given')
        expect(cell('mdd', period)).not.toHaveTextContent('—')
      }
      // Not ranked in 30D: still a dash, never a claim about the exchange.
      expect(cell('mdd', 30)).toHaveTextContent('—')
      expect(cell('mdd', 30)?.querySelector('[data-field-gap]')).toBeNull()
    })

    it('reads the source from the entry when no platform is passed', () => {
      render(<PublishedPeriodMetrics t={t} entries={[okx(90)]} />)

      expect(cell('mdd', 90)?.querySelector('[data-field-gap="not_provided"]')).not.toBeNull()
    })

    it('matches the matrix through a public alias of a serving slug', () => {
      // The profile and its entries know the source as `binance_web3_bsc`;
      // the matrix is keyed by the public name `binance_web3`.
      render(
        <PublishedPeriodMetrics
          t={t}
          platform={['binance_web3_bsc', 'binance_web3']}
          entries={[
            entry(90, {
              extras: {},
              provenance: { source: 'binance_web3_bsc', asOf: '2026-12-14T09:00:00.000Z' },
            }),
          ]}
        />
      )

      expect(cell('mdd', 90)?.querySelector('[data-field-gap="not_provided"]')).not.toBeNull()
    })

    it('says "No period" for a lifetime-only win rate', () => {
      render(
        <PublishedPeriodMetrics
          t={t}
          platform="binance_spot"
          entries={[entry(30, { headlineWinRate: null })]}
        />
      )

      expect(cell('win', 30)?.querySelector('[data-field-gap="not_per_window"]')).toHaveTextContent(
        'No period'
      )
    })

    it('keeps the dash for a gap that is ours and never labels a shown value', () => {
      render(
        <PublishedPeriodMetrics
          t={t}
          platform="okx_futures"
          entries={[okx(7, { headlineWinRate: null }), okx(90, { extras: { mdd: 9 } })]}
        />
      )

      // OKX publishes a win rate; a missing one is not the exchange's doing.
      expect(cell('win', 7)).toHaveTextContent('—')
      expect(cell('win', 7)?.querySelector('[data-field-gap]')).toBeNull()
      expect(cell('mdd', 90)).toHaveTextContent('-9.0%')
      expect(cell('mdd', 90)?.querySelector('[data-field-gap]')).toBeNull()
    })

    it('explains both kinds of dash in the footnote', () => {
      render(<PublishedPeriodMetrics t={t} entries={[entry(90)]} />)

      expect(
        screen.getByText(/not on that period’s ranking, or no value was published/)
      ).toBeInTheDocument()
    })
  })
})

describe('PublishedPeriodMetrics earlier-values note (#1460)', () => {
  it('adds the oldest earlier capture to the footnote, and nothing without one', () => {
    const asOf = new Date(Date.now() - 1 * 3_600_000).toISOString()
    const oldest = new Date(Date.now() - 6 * 3_600_000).toISOString()
    const view = render(
      <PublishedPeriodMetrics
        t={t}
        language="en"
        entries={[
          entry(30, { provenance: { source: 'binance_futures', asOf } }),
          entry(90, { provenance: { source: 'binance_futures', asOf, oldestValueAsOf: oldest } }),
        ]}
      />
    )
    expect(view.container).toHaveTextContent(
      /Some metrics were captured earlier, oldest 6 hours? ago/
    )
    view.unmount()

    const none = render(
      <PublishedPeriodMetrics
        t={t}
        language="en"
        entries={[entry(90, { provenance: { source: 'binance_futures', asOf } })]}
      />
    )
    expect(none.container).not.toHaveTextContent('captured earlier')
  })
})

describe('PublishedPeriodMetrics HTX drawdown above 100% (#1611)', () => {
  const htx = (extras: Record<string, unknown>) =>
    entry(90, { extras, provenance: { source: 'htx_futures', asOf: '2026-12-17T00:00:00.000Z' } })

  it('shows the exchange value, labelled with its basis, when no drawdown is published', () => {
    render(<PublishedPeriodMetrics t={t} entries={[htx({ exchange_mdd_roi_points: 157 })]} />)

    expect(cell('mdd', 90)).toHaveTextContent('-157.0%')
    const qualifier = cell('mdd', 90)?.querySelector('[data-exchange-mdd-basis="htx"]')
    expect(qualifier).toHaveTextContent('HTX basis')
    expect(qualifier).toHaveAttribute('aria-label', 'Max drawdown (HTX basis)')
    expect(screen.getByTestId('published-period-metrics')).toHaveTextContent(
      'HTX measures drawdown in return percentage points, so it can exceed 100%.'
    )
  })

  it('wraps before the marker on a narrow phone, never inside the figure (#1628)', () => {
    render(<PublishedPeriodMetrics t={t} entries={[htx({ exchange_mdd_roi_points: 208.9 })]} />)

    const value = cell('mdd', 90) as HTMLElement
    expect(value.style.overflowWrap).toBe('normal')
    expect(
      (value.querySelector('[data-exchange-mdd-basis="htx"]') as HTMLElement).style.display
    ).toBe('inline-block')
    // Row labels may still break anywhere to fit the first column.
    const label = screen
      .getByTestId('published-period-metrics')
      .querySelector('[data-metric="mdd"] [role="rowheader"]') as HTMLElement
    expect(label.style.overflowWrap).toBe('anywhere')
  })

  it('is unchanged without the value, and a published drawdown always wins', () => {
    const { container, unmount } = render(
      <PublishedPeriodMetrics t={t} entries={[htx({ mdd: 40, exchange_mdd_roi_points: 157 })]} />
    )
    expect(cell('mdd', 90)).toHaveTextContent('-40.0%')
    expect(container.querySelector('[data-exchange-mdd-basis]')).toBeNull()
    expect(container.querySelector('[data-exchange-mdd-note]')).toBeNull()
    unmount()

    const none = render(<PublishedPeriodMetrics t={t} entries={[htx({})]} />)
    expect(cell('mdd', 90)).toHaveTextContent('—')
    expect(none.container.querySelector('[data-exchange-mdd-basis]')).toBeNull()
    expect(none.container).not.toHaveTextContent('percentage points')
  })

  it('waits for the copy rather than print a bare value or key', () => {
    const bare = (key: string) => (key.startsWith('exchangeMddRoiPoints') ? key : t(key))
    render(<PublishedPeriodMetrics t={bare} entries={[htx({ exchange_mdd_roi_points: 157 })]} />)
    expect(cell('mdd', 90)).toHaveTextContent('—')
    expect(screen.getByTestId('published-period-metrics')).not.toHaveTextContent(
      'exchangeMddRoiPoints'
    )
  })

  it.each(['zh', 'ja', 'ko', 'en'] as const)('has the copy in %s', async (locale) => {
    const dict = (await import(`@/lib/i18n/${locale}`)).default as Record<string, string>
    for (const key of [
      'exchangeMddRoiPointsShort',
      'exchangeMddRoiPointsLabel',
      'exchangeMddRoiPointsNote',
    ]) {
      expect(typeof dict[key]).toBe('string')
      expect(dict[key]).toContain('HTX')
    }
    expect(dict.exchangeMddRoiPointsNote).toContain('100%')
  })
})

describe('PublishedPeriodMetrics Phemex drawdown at its 100% cap (#1658)', () => {
  const dict = (locale: 'zh' | 'ja' | 'ko' | 'en') =>
    ({ zh, ja, ko, en })[locale] as unknown as Record<string, string>
  const phemex = (timeframe: 30 | 90, extras: Record<string, unknown>) =>
    entry(timeframe, {
      extras,
      provenance: { source: 'phemex', asOf: '2026-12-18T00:00:00.000Z' },
    })

  it('shows -100.0% with the source-neutral marker and note, per window', () => {
    render(
      <PublishedPeriodMetrics
        t={t}
        entries={[phemex(30, { exchange_mdd_capped: 100 }), phemex(90, { mdd: 40 })]}
      />
    )
    expect(cell('mdd', 30)).toHaveTextContent('-100.0%')
    const qualifier = cell('mdd', 30)?.querySelector('[data-exchange-mdd-basis="exchange_capped"]')
    expect(qualifier).toHaveTextContent(dict('en').exchangeMddCappedShort)
    // #1674: the long marker may wrap inside its cell instead of overlapping the next column.
    expect((qualifier as HTMLElement).style.whiteSpace).not.toBe('nowrap')
    expect((qualifier as HTMLElement).style.maxWidth).toBe('100%')
    expect(qualifier).toHaveAttribute('aria-label', dict('en').exchangeMddCappedLabel)
    expect(cell('mdd', 90)).toHaveTextContent('-40.0%')
    const table = screen.getByTestId('published-period-metrics')
    expect(table).toHaveTextContent(dict('en').exchangeMddCappedNote)
    expect(table).not.toHaveTextContent('HTX')
  })

  it('a published drawdown wins and nothing is labelled', () => {
    const { container } = render(
      <PublishedPeriodMetrics t={t} entries={[phemex(30, { mdd: 40, exchange_mdd_capped: 100 })]} />
    )
    expect(cell('mdd', 30)).toHaveTextContent('-40.0%')
    expect(container.querySelector('[data-exchange-mdd-basis]')).toBeNull()
    expect(container.querySelector('[data-exchange-mdd-note]')).toBeNull()
  })

  it.each(['zh', 'ja', 'ko', 'en'] as const)('has source-neutral copy in %s', (locale) => {
    const d = dict(locale)
    for (const key of [
      'exchangeMddCappedShort',
      'exchangeMddCappedLabel',
      'exchangeMddCappedNote',
    ]) {
      expect(typeof d[key]).toBe('string')
      expect(d[key]).not.toMatch(/HTX|Phemex/i)
    }
    expect(d.exchangeMddCappedNote).toContain('100%')
  })
})
