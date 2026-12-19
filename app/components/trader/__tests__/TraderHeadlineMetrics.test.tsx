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
        pnlCurrency="USDT"
        winRate={61.25}
        maxDrawdown={18.2}
        t={t}
      />
    )
    expect(valueOf('exchange')).toBe('Bybit')
    // Same whole-number score as the homepage row (no "92.2" vs "92").
    expect(valueOf('score')).toBe('92')
    expect(valueOf('roi')).toBe('+160.9%')
    expect(valueOf('pnl')).toBe('+2.16M USDT')
    expect(valueOf('win')).toBe('61.3%')
    expect(valueOf('mdd')).toBe('-18.2%')
    expect(screen.getByText('roi (90D)')).toBeInTheDocument()
  })

  it('never clips a value: a long PnL may wrap on a narrow card (#921)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Binance"
        windowLabel="90D"
        arenaScore={65}
        roi={333}
        pnl={200_000}
        pnlCurrency="USDT"
        winRate={60}
        maxDrawdown={12}
        t={t}
      />
    )
    const value = screen
      .getByTestId('trader-headline-metrics')
      .querySelector<HTMLElement>('[data-metric="pnl"] dd')
    expect(value).toHaveTextContent('+200.0K USDT')
    expect(value?.style.whiteSpace).not.toBe('nowrap')
    expect(value?.style.textOverflow).not.toBe('ellipsis')
    expect(value?.style.overflow).not.toBe('hidden')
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

  it('shows contradictory exchange zeros as "—" with an explaining tooltip (#774)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Gate"
        windowLabel="30D"
        arenaScore={70}
        roi={-3}
        pnl={850}
        winRate={0}
        maxDrawdown={0}
        t={t}
      />
    )
    expect(valueOf('win')).toBe('—')
    expect(valueOf('mdd')).toBe('—')
    const root = screen.getByTestId('trader-headline-metrics')
    expect(root.querySelector('[data-metric="win"] dd')).toHaveAttribute(
      'title',
      'winRateContradictionRejected'
    )
    expect(screen.getByRole('img', { name: 'drawdownContradictionRejected' })).toHaveTextContent(
      '—'
    )
  })

  it('keeps plausible zeros (0% win rate while losing, 0% drawdown while profitable)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Gate"
        windowLabel="7D"
        arenaScore={40}
        roi={-1}
        pnl={-20}
        winRate={0}
        maxDrawdown={null}
        t={t}
      />
    )
    expect(valueOf('win')).toBe('0.0%')
  })

  it('explains a withheld PnL instead of a bare "—" (#799)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Binance"
        windowLabel="90D"
        arenaScore={92.32}
        roi={164.18}
        pnl={null}
        winRate={80.97}
        maxDrawdown={55.97}
        pnlNote="pnlCurrencyUnverified"
        t={t}
      />
    )
    expect(valueOf('score')).toBe('92')
    expect(valueOf('pnl')).toBe('—')
    const root = screen.getByTestId('trader-headline-metrics')
    expect(root.querySelector('[data-metric="pnl"] dd')).toHaveAttribute(
      'title',
      'pnlCurrencyUnverified'
    )
    expect(screen.getByRole('img', { name: 'pnlCurrencyUnverified' })).toHaveTextContent('—')
  })

  it('never annotates a real PnL value', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Bybit"
        windowLabel="90D"
        arenaScore={80}
        roi={10}
        pnl={1200}
        pnlCurrency="USD"
        winRate={50}
        maxDrawdown={5}
        pnlNote="pnlCurrencyUnverified"
        t={t}
      />
    )
    const root = screen.getByTestId('trader-headline-metrics')
    expect(root.querySelector('[data-metric="pnl"] dd')).not.toHaveAttribute('title')
  })

  it('withholds a PnL without a verified currency instead of labelling it "$" (#802)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Binance"
        windowLabel="90D"
        arenaScore={80}
        roi={10}
        pnl={82_200}
        pnlCurrency={null}
        winRate={50}
        maxDrawdown={5}
        t={t}
      />
    )
    expect(valueOf('pnl')).toBe('—')
    expect(screen.getByRole('img', { name: 'pnlCurrencyUnverified' })).toHaveTextContent('—')
  })

  it('ignores a currency that is not one of the four verified units (#802)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="OKX"
        windowLabel="30D"
        arenaScore={80}
        roi={10}
        pnl={-1_250_000}
        pnlCurrency="BTC"
        winRate={50}
        maxDrawdown={5}
        t={t}
      />
    )
    expect(valueOf('pnl')).toBe('—')
  })

  it('labels a verified PnL with its own unit, USDx included (#802)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Bybit MT5"
        windowLabel="7D"
        arenaScore={80}
        roi={-4}
        pnl={-950}
        pnlCurrency="USDx"
        winRate={50}
        maxDrawdown={5}
        t={t}
      />
    )
    expect(valueOf('pnl')).toBe('-950.00 USDx')
  })

  it('shows a skeleton, not "—", while the values are loading (#825)', () => {
    render(
      <TraderHeadlineMetrics
        exchange="Bybit"
        windowLabel="90D"
        arenaScore={null}
        roi={null}
        pnl={null}
        winRate={null}
        maxDrawdown={null}
        loading
        t={t}
      />
    )
    const grid = screen.getByTestId('trader-headline-metrics')
    expect(grid).toHaveAttribute('aria-busy', 'true')
    expect(valueOf('exchange')).toBe('Bybit')
    for (const metric of ['score', 'roi', 'pnl', 'win', 'mdd']) {
      const dd = grid.querySelector(`[data-metric="${metric}"] dd`)
      expect(dd).toHaveAttribute('data-loading', 'true')
      expect(dd?.textContent).toBe('')
    }
    expect(grid.textContent).not.toContain('—')
  })

  it('labels a profitable-days win rate and leaves a per-trade one plain (#825)', () => {
    const props = {
      exchange: 'OKX',
      windowLabel: '90D',
      arenaScore: 70,
      roi: 12,
      pnl: null,
      winRate: 64.2,
      maxDrawdown: 8,
      t,
    }
    const view = render(<TraderHeadlineMetrics {...props} winRateBasis="profitable_days" />)
    const label = () =>
      screen.getByTestId('trader-headline-metrics').querySelector('[data-metric="win"] dt')
    expect(label()?.textContent).toBe('winRatewinRateBasisProfitableDays')
    expect(label()?.querySelector('[data-win-rate-basis]')).toHaveAttribute(
      'title',
      'winRateBasisProfitableDaysTooltip'
    )
    expect(valueOf('win')).toBe('64.2%')

    view.unmount()
    render(<TraderHeadlineMetrics {...props} />)
    expect(label()?.textContent).toBe('winRate')
    expect(label()?.querySelector('[data-win-rate-basis]')).toBeNull()
  })

  describe('a blank the exchange itself explains (#954)', () => {
    const base = {
      exchange: 'OKX',
      windowLabel: '90D',
      arenaScore: 70,
      roi: 12,
      pnl: null,
      winRate: 55,
      maxDrawdown: null,
      t,
    }

    it('says the exchange does not provide a missing drawdown it never publishes', () => {
      render(<TraderHeadlineMetrics {...base} platform="okx_futures" />)
      const note = screen.getByTestId('metric-gap-mdd')
      expect(note).toHaveTextContent('fieldNotProvidedBySource')
      expect(note).toHaveAttribute('title', 'fieldNotProvidedBySourceTip')
      expect(screen.queryByTestId('metric-gap-win')).not.toBeInTheDocument()
    })

    it('says "not per period" where the exchange shows one lifetime value', () => {
      render(
        <TraderHeadlineMetrics {...base} winRate={null} maxDrawdown={9} platform="binance_spot" />
      )
      expect(screen.getByTestId('metric-gap-win')).toHaveTextContent('fieldNotPerWindowBySource')
      expect(screen.queryByTestId('metric-gap-mdd')).not.toBeInTheDocument()
    })

    it('leaves a blank unexplained when the field is a gap, not a wall', () => {
      // binance_futures does publish drawdown: a missing one is ours to fix.
      render(<TraderHeadlineMetrics {...base} platform="binance_futures" />)
      expect(valueOf('mdd')).toBe('—')
      expect(screen.queryByTestId('metric-gap-mdd')).not.toBeInTheDocument()
    })

    it('never annotates a value that is shown', () => {
      render(<TraderHeadlineMetrics {...base} maxDrawdown={9} platform="okx_futures" />)
      expect(valueOf('mdd')).toBe('-9.0%')
      expect(screen.queryByTestId('metric-gap-mdd')).not.toBeInTheDocument()
    })

    it('explains nothing without a platform', () => {
      render(<TraderHeadlineMetrics {...base} />)
      expect(screen.queryByTestId('metric-gap-mdd')).not.toBeInTheDocument()
    })
  })

  // #988: the exchange publishes opposite-sign ROI and PnL in one row; both are
  // shown, and the PnL card says the pair is the exchange's.
  it('notes an exchange ROI/PnL pair with opposite signs and still shows both', () => {
    render(
      <TraderHeadlineMetrics
        exchange="LBank"
        windowLabel="7D"
        arenaScore={40}
        roi={7.28}
        pnl={-575.38}
        pnlCurrency="USDT"
        winRate={null}
        maxDrawdown={null}
        t={t}
      />
    )
    expect(valueOf('roi')).toBe('+7.3%')
    // The PnL itself stays shown; the note only follows it.
    expect(valueOf('pnl')).toMatch(/^-575\.38 USDT/)
    const note = screen.getByTestId('metric-sign-note-pnl')
    expect(note).toHaveTextContent('roiPnlSignMismatchLabel')
    expect(note).toHaveAttribute('title', 'roiPnlSignMismatchTip')
  })

  it('adds no note when the signs agree or a side is missing', () => {
    const { rerender } = render(
      <TraderHeadlineMetrics
        exchange="LBank"
        windowLabel="7D"
        arenaScore={40}
        roi={7.28}
        pnl={575.38}
        pnlCurrency="USDT"
        winRate={null}
        maxDrawdown={null}
        t={t}
      />
    )
    expect(screen.queryByTestId('metric-sign-note-pnl')).toBeNull()
    rerender(
      <TraderHeadlineMetrics
        exchange="LBank"
        windowLabel="7D"
        arenaScore={40}
        roi={7.28}
        pnl={-575.38}
        pnlCurrency={null}
        winRate={null}
        maxDrawdown={null}
        t={t}
      />
    )
    // A PnL withheld for its unit is not shown, so there is no pair to explain.
    expect(screen.queryByTestId('metric-sign-note-pnl')).toBeNull()
  })
})

describe('HTX drawdown above 100% on the drawdown card (#1624)', () => {
  // The marker copy is the period table's (#1615); a bare key means "not loaded".
  const withCopy = (key: string) =>
    (
      ({
        exchangeMddRoiPointsShort: 'HTX basis',
        exchangeMddRoiPointsLabel: 'Max drawdown (HTX basis)',
        exchangeMddRoiPointsNote:
          'HTX measures drawdown in ROI percentage points; it can exceed 100%.',
      }) as Record<string, string>
    )[key] ?? key
  const base = {
    exchange: 'HTX',
    platform: 'htx_futures',
    windowLabel: '90D',
    arenaScore: 70,
    roi: 120,
    pnl: 5_000,
    pnlCurrency: 'USDT',
    winRate: 55,
    t: withCopy,
  } as const

  it('shows the exchange value with the HTX marker when no drawdown is published', () => {
    render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={null}
        exchangeMdd={{ value: 208.94, basis: 'htx' }}
      />
    )
    const card = screen
      .getByTestId('trader-headline-metrics')
      .querySelector<HTMLElement>('[data-metric="mdd"] dd')
    expect(card).toHaveTextContent('-208.9%')
    const marker = card?.querySelector('[data-exchange-mdd-basis="htx"]')
    expect(marker).toHaveTextContent('HTX basis')
    expect(marker).toHaveAttribute('aria-label', 'Max drawdown (HTX basis)')
    expect(marker).toHaveAttribute(
      'title',
      'Max drawdown (HTX basis): HTX measures drawdown in ROI percentage points; it can exceed 100%.'
    )
    // A shown value is not also called a field the exchange does not provide.
    expect(screen.queryByTestId('metric-gap-mdd')).not.toBeInTheDocument()
  })

  it('keeps a published drawdown unchanged', () => {
    render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={42.5}
        exchangeMdd={{ value: 208.94, basis: 'htx' }}
      />
    )
    expect(valueOf('mdd')).toBe('-42.5%')
    expect(document.querySelector('[data-exchange-mdd-basis]')).toBeNull()
  })

  it('keeps "—" without the exchange value', () => {
    render(<TraderHeadlineMetrics {...base} maxDrawdown={null} />)
    expect(valueOf('mdd')).toBe('—')
    expect(document.querySelector('[data-exchange-mdd-basis]')).toBeNull()
  })

  it('ignores a value at or below 100 (the published drawdown covers those)', () => {
    render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={null}
        exchangeMdd={{ value: 100, basis: 'htx' }}
      />
    )
    expect(valueOf('mdd')).toBe('—')
    expect(document.querySelector('[data-exchange-mdd-basis]')).toBeNull()
  })

  it('waits for the copy rather than print a bare value or key', () => {
    render(
      <TraderHeadlineMetrics
        {...base}
        t={t}
        maxDrawdown={null}
        exchangeMdd={{ value: 208.94, basis: 'htx' }}
      />
    )
    expect(valueOf('mdd')).toBe('—')
    expect(screen.getByTestId('trader-headline-metrics')).not.toHaveTextContent(
      'exchangeMddRoiPoints'
    )
  })
})

describe('Phemex drawdown at its 100% cap on the drawdown card (#1658)', () => {
  const withCopy = (key: string) =>
    (
      ({
        exchangeMddRoiPointsShort: 'HTX basis',
        exchangeMddCappedShort: 'As shown by exchange',
        exchangeMddCappedLabel: 'Max drawdown (as shown by the exchange)',
        exchangeMddCappedNote: 'The exchange reports this drawdown as 100%.',
      }) as Record<string, string>
    )[key] ?? key
  const base = {
    exchange: 'Phemex',
    platform: 'phemex',
    windowLabel: '30D',
    arenaScore: 10,
    roi: -455.08,
    pnl: -1_000,
    pnlCurrency: 'USDT',
    winRate: 20,
    t: withCopy,
  } as const

  it('shows -100.0% with the source-neutral marker, never the HTX one', () => {
    render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={null}
        exchangeMdd={{ value: 100, basis: 'exchange_capped' }}
      />
    )
    const card = screen
      .getByTestId('trader-headline-metrics')
      .querySelector<HTMLElement>('[data-metric="mdd"] dd')
    expect(card).toHaveTextContent('-100.0%')
    const marker = card?.querySelector('[data-exchange-mdd-basis="exchange_capped"]')
    expect(marker).toHaveTextContent('As shown by exchange')
    expect(marker).toHaveAttribute('aria-label', 'Max drawdown (as shown by the exchange)')
    expect(card).not.toHaveTextContent('HTX')
  })

  it('never shows a capped value other than 100, nor one over a published drawdown', () => {
    const { unmount } = render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={null}
        exchangeMdd={{ value: 157, basis: 'exchange_capped' }}
      />
    )
    expect(valueOf('mdd')).toBe('—')
    unmount()
    render(
      <TraderHeadlineMetrics
        {...base}
        maxDrawdown={42.5}
        exchangeMdd={{ value: 100, basis: 'exchange_capped' }}
      />
    )
    expect(valueOf('mdd')).toBe('-42.5%')
    expect(document.querySelector('[data-exchange-mdd-basis]')).toBeNull()
  })
})
