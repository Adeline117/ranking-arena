import { render, screen, within } from '@testing-library/react'
import SSRRankingTable from '../SSRRankingTable'
import type { InitialTrader } from '@/lib/getInitialTraders'
import { getCriticalCss } from '@/lib/performance/critical-css'

jest.mock('@/lib/i18n/server', () => {
  const en = jest.requireActual('@/lib/i18n/en').default as Record<string, string>
  return {
    getStaticTranslation: () => ({
      t: (key: string) => (key === 'holderBadge' ? 'Holder' : (en[key] ?? key)),
    }),
  }
})

const traders: InitialTrader[] = [
  {
    id: 'alpha-id',
    handle: 'Alpha Trader',
    rank: 7,
    roi: 42.5,
    pnl: 125000,
    win_rate: 61.2,
    max_drawdown: 8.4,
    followers: 10,
    source: 'binance_futures',
    source_type: 'futures',
    avatar_url: null,
    arena_score: 88,
    sharpe: 2.4,
    trades_count: 120,
    score_confidence: 'full',
  },
  {
    id: 'wallet-id',
    handle: 'Wallet Holder',
    rank: 11,
    roi: -4.25,
    pnl: -420,
    win_rate: null,
    max_drawdown: 0.01,
    followers: 0,
    source: 'hyperliquid',
    source_type: 'web3',
    avatar_url: null,
    arena_score: 64,
    sharpe: null,
    trades_count: 0,
    score_confidence: 'partial',
  },
]

describe('SSRRankingTable responsive layout', () => {
  it('renders contradictory exchange zeros as a dash with an explaining label (#774)', async () => {
    const contradictory: InitialTrader = {
      ...traders[0],
      id: 'contradictory-id',
      roi: -2.1,
      pnl: 3400,
      win_rate: 0,
      max_drawdown: 0,
    }
    const view = await SSRRankingTable({ traders: [contradictory] })
    const { container } = render(view)
    const win = container.querySelector('.ssr-winrate-cell .ssr-metric-value')!
    const mdd = container.querySelector('.ssr-mdd-cell .ssr-metric-value')!
    expect(win).toHaveTextContent('—')
    expect(win.getAttribute('title')).toMatch(/0% win rate despite a profit/)
    expect(mdd).toHaveTextContent('—')
    expect(mdd.getAttribute('title')).toMatch(/0% drawdown despite a loss/)
  })

  // #1033: the label must be there before (and without) JavaScript.
  it('labels an Arena-computed ROI in the server-rendered row, stacked under the number', async () => {
    const computed = { ...traders[0], roi_basis: 'peak_open_collateral_usd' }
    const { container } = render(await SSRRankingTable({ traders: [computed, traders[1]] }))
    const cells = container.querySelectorAll('.ssr-roi-cell')
    expect(cells[0]).toHaveClass('mrow-m-stacked')
    expect(cells[0].querySelector('[data-roi-basis="peak_open_collateral_usd"]')).not.toBeNull()
    expect(cells[1]).not.toHaveClass('mrow-m-stacked')
    expect(cells[1].querySelector('[data-roi-basis]')).toBeNull()
    expect(getCriticalCss().replace(/\s+/g, '')).toContain(
      '.ssr-roi-cell.mrow-m-stacked{flex-direction:column;'
    )
  })

  it('renders a desktop table information architecture with one link/value tree per trader', async () => {
    const view = await SSRRankingTable({ traders })
    const { container } = render(view)

    const header = container.querySelector('.ssr-ranking-header')
    expect(header).not.toBeNull()
    expect(header).toHaveClass('ssr-ranking-grid')
    expect(header).toHaveTextContent('RankTraderScoreROI (90D)PnLWinMDD')

    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(traders.length)
    expect(screen.getAllByText('Alpha Trader')).toHaveLength(1)
    expect(screen.getAllByText('Wallet Holder')).toHaveLength(1)

    const firstRow = links[0]
    expect(firstRow).toHaveClass('ssr-ranking-entry', 'ssr-ranking-grid')
    expect(firstRow).toHaveAttribute('href', '/trader/alpha-id?platform=binance_futures')
    expect(firstRow).toHaveAccessibleName(expect.stringContaining('Rank 7:'))
    expect(within(firstRow).getByText('7')).toBeInTheDocument()
    expect(within(firstRow).getByText('88')).toBeInTheDocument()
    expect(firstRow.querySelector('.ssr-rank-cell')).not.toBeNull()
    expect(firstRow.querySelector('.ssr-trader-cell')).not.toBeNull()
    expect(firstRow.querySelector('.ssr-score-cell')).not.toBeNull()
    expect(firstRow.querySelector('.ssr-roi-cell')).not.toBeNull()
    expect(firstRow.querySelector('.ssr-supporting-metrics')).not.toBeNull()
    expect(container.querySelectorAll('.ssr-card')).toHaveLength(0)
  })

  it('keeps the desktop grid in critical CSS and reflows the same cells into compact rows below 768px', () => {
    const css = getCriticalCss().replace(/\s+/g, '')

    expect(css).toContain(
      // Mirrors RankingTable's default desktop template (score/roi/pnl/win/mdd).
      '.ssr-ranking-grid{display:grid;grid-template-columns:40pxminmax(0,1.5fr)58px96px120px64px64px;'
    )
    // Owner decision 2026-11-13: ~56px flat rows (rank | trader | score | one
    // metric) shared with the client MobileRankRows — no per-row cards/tiles.
    expect(css).toContain(
      '.ssr-ranking-table{padding:0;background:transparent}.ssr-ranking-header{display:none}'
    )
    expect(css).toContain(
      '.mrow-head,.mrow{display:grid;grid-template-columns:24pxminmax(0,1fr)44px84px;'
    )
    expect(css).toContain('.mrow{position:relative;height:56px;min-height:56px;margin:0;')
    expect(css).toContain('.mrow-top-1{box-shadow:inset3px00var(--color-rank-gold)}')
    expect(css).toContain('.ssr-supporting-metrics{display:contents}')
    // Only the chosen secondary metric is visible (default ROI).
    expect(css).toContain('html:not([data-rank-metric]).mrow.mrow-m-roi')
    expect(css).not.toContain('grid-template-areas:"ranktraderscore""roiroiroi"')
    expect(css).not.toContain('.ssr-desktop-row')
    expect(css).not.toContain('.ssr-mobile-card')
  })

  it('marks every SSR row cell with the shared compact-row classes', async () => {
    const view = await SSRRankingTable({ traders })
    const { container } = render(view)
    const row = container.querySelector('.ssr-ranking-entry')

    expect(row).toHaveClass('mrow')
    for (const cls of [
      '.mrow-rank',
      '.mrow-trader',
      '.mrow-name',
      '.mrow-tag',
      '.mrow-score',
      '.mrow-m-roi',
      '.mrow-m-pnl',
      '.mrow-m-win',
      '.mrow-m-mdd',
    ]) {
      expect(row?.querySelector(cls)).not.toBeNull()
    }
    expect(container.querySelector('.mrow-head')).not.toBeNull()
  })

  it('renders Win% and MDD neutral and keeps gain/loss color only on ROI and PnL', async () => {
    const view = await SSRRankingTable({ traders })
    const { container } = render(view)
    const row = container.querySelector('.ssr-ranking-entry') as HTMLElement

    const win = row.querySelector('.ssr-winrate-cell .ssr-metric-value') as HTMLElement
    expect(win.getAttribute('style')).toBeNull()
    const mdd = row.querySelector('.ssr-mdd-cell') as HTMLElement
    expect(mdd).toHaveTextContent('-8.4%')
    expect(mdd).not.toHaveTextContent('▼')
    expect(mdd.innerHTML).not.toContain('accent-error')
    expect(row.querySelector('.ssr-roi-cell')?.innerHTML).toContain('accent-success')
  })

  it('distinguishes zero, tiny, and invalid drawdown in the server-rendered shell', async () => {
    const drawdownCases: InitialTrader[] = [
      { ...traders[0], id: 'zero-mdd', handle: 'Zero MDD', max_drawdown: 0 },
      { ...traders[0], id: 'tiny-mdd', handle: 'Tiny MDD', max_drawdown: 0.01 },
      { ...traders[0], id: 'invalid-mdd', handle: 'Invalid MDD', max_drawdown: 100.01 },
    ]
    const view = await SSRRankingTable({ traders: drawdownCases })
    const { container } = render(view)
    const mddCells = container.querySelectorAll('.ssr-mdd-cell')

    expect(mddCells).toHaveLength(3)
    expect(mddCells[0]).toHaveTextContent('0.0%')
    expect(mddCells[0]).not.toHaveTextContent('▼')
    expect(mddCells[1]).toHaveTextContent('< 0.1%')
    expect(mddCells[2]).toHaveTextContent('—')
    expect(mddCells[2]).not.toHaveTextContent('▼')
  })

  it('server-renders an idle-window row with the no-trading label and no score', async () => {
    const view = await SSRRankingTable({
      traders: [
        { ...traders[0], id: 'idle', handle: 'Idle Trader', idle_window: true, arena_score: 0.01 },
      ],
    })
    const { container } = render(view)

    expect(container.querySelector('[data-testid="idle-window-label"]')).not.toBeNull()
    expect(container.querySelector('.ssr-score-badge')).toHaveTextContent('—')
  })

  it('keeps unknown source metrics unknown without a fabricated zero bar or aria value', async () => {
    const view = await SSRRankingTable({
      traders: [
        {
          ...traders[0],
          id: 'unknown-metrics',
          handle: 'Unknown Metrics',
          roi: null,
          pnl: null,
          arena_score: null,
          score_confidence: null,
        },
      ],
    })
    const { container } = render(view)
    const row = screen.getByRole('link', { name: /unknown metrics/i })

    expect(row).toHaveAccessibleName(expect.stringContaining('Arena Score unknown, ROI unknown'))
    expect(within(row).getAllByText('—').length).toBeGreaterThanOrEqual(3)
    expect(container.querySelector('.ssr-roi-track')).toBeNull()
    expect(row).not.toHaveAccessibleName(expect.stringContaining('ROI +0.00%'))
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'does not server-render non-finite supporting metrics for %p',
    async (metric) => {
      const view = await SSRRankingTable({
        traders: [
          {
            ...traders[0],
            id: 'unknown-supporting-metrics',
            handle: 'Unknown Supporting Metrics',
            win_rate: metric,
            sharpe: metric,
          },
        ],
      })
      const { container } = render(view)

      expect(container.querySelector('.ssr-winrate-cell')).toHaveTextContent('—')
      expect(container.querySelector('.ssr-sharpe-cell')).toHaveTextContent('—')
      expect(container).not.toHaveTextContent('NaN')
      expect(container).not.toHaveTextContent('Infinity')
    }
  )

  it('uses neutral empty-state copy instead of an unverified refresh cadence', async () => {
    const view = await SSRRankingTable({ traders: [] })
    render(view)

    expect(
      screen.getByText(
        'Latest published ranking data will appear here / 最新已发布排行数据将在此显示'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/refreshes every few minutes/i)).not.toBeInTheDocument()
  })

  describe('a blank the exchange itself explains (#1128)', () => {
    const row = async (overrides: Partial<InitialTrader>) => {
      const { container } = render(
        await SSRRankingTable({ traders: [{ ...traders[0], ...overrides }] })
      )
      return container.querySelector('.ssr-ranking-entry') as HTMLElement
    }

    it('labels a drawdown the exchange never publishes before hydration', async () => {
      const entry = await row({ source: 'okx_futures', max_drawdown: null })
      const label = entry.querySelector('.ssr-mdd-cell [data-field-gap="not_provided"]')

      expect(label).toHaveTextContent('Not given')
      expect(entry.querySelector('.ssr-mdd-cell')).not.toHaveTextContent('—')
    })

    it('says "No period" for a lifetime-only win rate', async () => {
      const entry = await row({ source: 'binance_spot', win_rate: null })

      expect(
        entry.querySelector('.ssr-winrate-cell [data-field-gap="not_per_window"]')
      ).toHaveTextContent('No period')
    })

    it('keeps the dash for our own gap, a rejected value and a holder wallet', async () => {
      const ours = await row({ source: 'binance_futures', win_rate: null, max_drawdown: null })
      expect(ours.querySelector('[data-field-gap]')).toBeNull()
      expect(ours.querySelector('.ssr-mdd-cell')).toHaveTextContent('—')

      const rejected = await row({ source: 'binance_spot', win_rate: 0, pnl: 500 })
      expect(rejected.querySelector('.ssr-winrate-cell [data-field-gap]')).toBeNull()

      const holder = await row({ source: 'binance_spot', win_rate: null, trades_count: 0 })
      expect(holder.querySelector('.ssr-winrate-cell')).toHaveTextContent('Holder')
      expect(holder.querySelector('.ssr-winrate-cell [data-field-gap]')).toBeNull()
    })

    it('styles the label small and muted in the critical CSS', () => {
      expect(getCriticalCss()).toMatch(/\.ssr-field-gap\{[^}]*font-size:12px/)
    })
  })
})

describe('SSRRankingTable derived-period mark (#1344)', () => {
  it('marks only rows whose period was assembled from detail pages', async () => {
    const [plain, wallet] = traders
    const derived: InitialTrader = {
      ...plain,
      id: 'derived-id',
      handle: 'Derived',
      rank: 3,
      period_derived: true,
    }
    const notDerived: InitialTrader = { ...wallet, period_derived: false }
    render(await SSRRankingTable({ traders: [derived, notDerived, plain] }))

    const marks = document.querySelectorAll('[data-derived-period]')
    expect(marks).toHaveLength(1)
    const row = marks[0].closest('a')
    expect(row?.getAttribute('href')).toContain('derived-id')
    expect(marks[0].getAttribute('title')).toContain('From detail pages')
  })
})

describe('SSRRankingTable trader names (#1430)', () => {
  it('shows a masked handle as the name the hydrated row shows', async () => {
    const masked: InitialTrader = { ...traders[0], id: '1014523930', handle: '******930' }
    const { container } = render(await SSRRankingTable({ traders: [masked] }))

    expect(container.querySelector('.mrow-name')?.textContent).toBe('Binance #523930')
    expect(container.textContent).not.toContain('******930')
  })
})
