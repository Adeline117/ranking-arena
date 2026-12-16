import { fireEvent, render, screen } from '@testing-library/react'
import { MobileRankHeader, TraderMobileRow } from '../MobileRankRows'
import { LS_KEY_MOBILE_METRIC, MOBILE_METRIC_ATTR } from '../mobile-metric'
import { TraderMetricCells } from '../TraderMetricCells'
import type { Trader } from '../RankingTable'
import { RankingPeriodContext } from '../RankingPeriodContext'
import { getCriticalCss } from '@/lib/performance/critical-css'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

const trader: Trader = {
  id: 'mobile-1',
  handle: 'Mobile Trader',
  source: 'binance_futures',
  roi: 42.5,
  pnl: 1250,
  win_rate: 61.2,
  max_drawdown: 12.34,
  followers: 0,
  arena_score: 87.4,
  rank: 2,
  score_confidence: 'full',
}

const parseSourceInfo = () => ({ exchange: 'Binance', type: 'Futures', typeColor: '#888' }) as never

describe('Mobile compact ranking rows (owner 2026-11-13)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.removeAttribute(MOBILE_METRIC_ATTR)
  })

  it('renders one flat link row: rank, name + source tag, Score and all four metric slots', () => {
    render(
      <TraderMobileRow trader={trader} rank={2} language="en" parseSourceInfo={parseSourceInfo} />
    )
    const link = screen.getByRole('link')

    expect(link).toHaveAttribute('href', '/trader/mobile-1?platform=binance_futures')
    expect(link).toHaveClass('mrow', 'mrow-top', 'mrow-top-2')
    // Localized via i18n keys (the mock t echoes the key), never inline English.
    expect(link).toHaveAccessibleName('#2 Mobile Trader, arenaScoreAria, roiValueAria')
    expect(link.querySelector('.mrow-rank')).toHaveTextContent('2')
    expect(link.querySelector('.mrow-name')).toHaveTextContent('Mobile Trader')
    // Exchange name precedes the product tag (#694).
    expect(link.querySelector('.mrow-tag')).toHaveTextContent('Binance · Futures')
    expect(link.querySelector('.mrow-score')).toHaveTextContent('87')
    expect(link.querySelector('.mrow-m-roi')).toHaveTextContent('+42.5%')
    expect(link.querySelector('.mrow-m-win')).toHaveTextContent('61.2%')
    expect(link.querySelector('.mrow-m-mdd')).toHaveTextContent('-12.3%')
    // No card chrome or grey metric tiles inside the row.
    expect(link.querySelector('.glass-card, .trader-card-contained')).toBeNull()
  })

  it('keeps the update time in its own part so only the source label can be cut (#907)', () => {
    render(
      <TraderMobileRow
        trader={{ ...trader, source_as_of: '2026-12-03T08:00:00.000Z' }}
        rank={2}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    const tag = screen.getByRole('link').querySelector('.mrow-tag')!
    const time = tag.querySelector('time')!

    expect(tag).toHaveClass('mrow-tag-split')
    expect(tag.querySelector('.mrow-tag-src')).toHaveTextContent(/^Binance · Futures$/)
    expect(tag.querySelector('.mrow-tag-type')).toHaveTextContent('· Futures')
    expect(tag.querySelector('.mrow-tag-time')).toContainElement(time)
    expect(tag.querySelector('.mrow-tag-src')).not.toContainElement(time)
    expect(time).toHaveAttribute('datetime', '2026-12-03T08:00:00.000Z')
    expect(time.textContent).not.toBe('')
  })

  it("shows a derived period's own data time, a native period's source watermark (#1373)", () => {
    const { rerender } = render(
      <TraderMobileRow
        trader={{
          ...trader,
          source_as_of: '2026-12-03T08:00:00.000Z',
          data_as_of: '2026-12-02T05:00:00.000Z',
          period_derived: true,
        }}
        rank={2}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    const time = () => screen.getByRole('link').querySelector('time')!
    expect(time()).toHaveAttribute('datetime', '2026-12-02T05:00:00.000Z')

    // Native board: an older data_as_of (a profile-captured risk metric)
    // never dates the board's ROI/PnL.
    rerender(
      <TraderMobileRow
        trader={{
          ...trader,
          source_as_of: '2026-12-03T08:00:00.000Z',
          data_as_of: '2026-12-02T05:00:00.000Z',
          period_derived: false,
        }}
        rank={2}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    expect(time()).toHaveAttribute('datetime', '2026-12-03T08:00:00.000Z')

    rerender(
      <TraderMobileRow
        trader={{ ...trader, source_as_of: '2026-12-03T08:00:00.000Z', data_as_of: null }}
        rank={2}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    expect(time()).toHaveAttribute('datetime', '2026-12-03T08:00:00.000Z')
  })

  it('renders a row without a capture time as one plain source label', () => {
    render(
      <TraderMobileRow trader={trader} rank={2} language="en" parseSourceInfo={parseSourceInfo} />
    )
    const tag = screen.getByRole('link').querySelector('.mrow-tag')!
    expect(tag).not.toHaveClass('mrow-tag-split')
    expect(tag.querySelector('time')).toBeNull()
  })

  it('labels a profitable-days win rate (#630) and nothing for the per-trade default', () => {
    const { rerender } = render(
      <TraderMobileRow
        trader={{ ...trader, source: 'okx_futures', win_rate_basis: 'profitable_days' }}
        rank={2}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    const win = () => screen.getByRole('link').querySelector('.mrow-m-win')!
    expect(win()).toHaveTextContent('61.2%winRateBasisProfitableDaysShort')
    expect(win().querySelector('[data-win-rate-basis]')).toHaveAttribute(
      'title',
      'winRateBasisProfitableDaysTooltip'
    )

    rerender(
      <TraderMobileRow trader={trader} rank={2} language="en" parseSourceInfo={parseSourceInfo} />
    )
    expect(win().querySelector('[data-win-rate-basis]')).toBeNull()
  })

  it('re-renders the drawdown note when only the contradiction flag changes', () => {
    // The memoized row must not treat a changed mdd_contradiction as "equal",
    // or the cell would keep the previous explanation after a data refresh.
    const base = { ...trader, max_drawdown: null, mdd_contradiction: false }
    const { rerender } = render(
      <TraderMobileRow trader={base} rank={9} language="en" parseSourceInfo={parseSourceInfo} />
    )
    const cell = () => screen.getByRole('link').querySelector('.mrow-m-mdd .rank-stat')
    expect(cell()).not.toHaveAttribute('title')

    rerender(
      <TraderMobileRow
        trader={{ ...base, mdd_contradiction: true }}
        rank={9}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    expect(cell()).toHaveTextContent('—')
    expect(cell()).toHaveAttribute('title', 'drawdownContradictionRejected')
  })

  it('shows contradictory exchange zeros as a dash with an explaining label (#774)', () => {
    render(
      <TraderMobileRow
        trader={{ ...trader, win_rate: 0, pnl: 980, roi: -1.5, max_drawdown: 0 }}
        rank={5}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    const link = screen.getByRole('link')
    const win = link.querySelector('.mrow-m-win .rank-stat')!
    const mdd = link.querySelector('.mrow-m-mdd .rank-stat')!
    expect(win).toHaveTextContent('—')
    expect(win).toHaveAttribute('title', 'winRateContradictionRejected')
    expect(win).toHaveAttribute('aria-label', 'winRateContradictionRejected')
    expect(mdd).toHaveTextContent('—')
    expect(mdd).toHaveAttribute('title', 'drawdownContradictionRejected')
  })

  it('an idle-window row shows the no-trading label instead of a score', () => {
    render(
      <TraderMobileRow
        trader={{ ...trader, idle_window: true, arena_score: 0.01, roi: 0, pnl: 0 }}
        rank={4261}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    const link = screen.getByRole('link')
    expect(link).toHaveAccessibleName('#4261 Mobile Trader, noTradingThisPeriod, roiValueAria')
    expect(link.querySelector('.mrow-tag')).toHaveTextContent('noTradingThisPeriod')
    expect(link.querySelector('.mrow-score')).toHaveTextContent('—')
    expect(link.querySelector('.mrow-score')).not.toHaveTextContent('0')
    // Its own win rate and drawdown are still shown when present.
    expect(link.querySelector('.mrow-m-win')).toHaveTextContent('61.2%')
  })

  it.each([
    ['partial', 'scoreConfidencePartial'],
    ['minimal', 'scoreConfidenceMinimal'],
  ] as const)(
    'marks a %s-data score with a localized, named note and no penalty figure',
    (confidence, key) => {
      render(
        <TraderMobileRow
          trader={{ ...trader, score_confidence: confidence }}
          rank={7}
          language="en"
          parseSourceInfo={parseSourceInfo}
        />
      )
      // Hidden from the row's own accessible name (the cell is aria-hidden), so
      // look it up by title: the copy is an i18n key, never inline English.
      const note = screen.getByTitle(key)
      expect(note).toHaveAttribute('aria-label', key)
      expect(note.getAttribute('title')).not.toMatch(/%|\u00d7/)
    }
  )

  it('says what the score ring color means, and not on a row without a score (#907)', () => {
    const { rerender } = render(
      <TraderMobileRow trader={trader} rank={7} language="en" parseSourceInfo={parseSourceInfo} />
    )
    expect(screen.getByRole('link').querySelector('.mrow-score')).toHaveAttribute(
      'title',
      'scoreRingColorHint'
    )

    rerender(
      <TraderMobileRow
        trader={{ ...trader, arena_score: null }}
        rank={7}
        language="en"
        parseSourceInfo={parseSourceInfo}
      />
    )
    expect(screen.getByRole('link').querySelector('.mrow-score')).not.toHaveAttribute('title')
  })

  it('shows no data note on a score with complete data', () => {
    render(
      <TraderMobileRow trader={trader} rank={7} language="en" parseSourceInfo={parseSourceInfo} />
    )
    expect(screen.queryByTitle(/scoreConfidence/)).toBeNull()
  })

  it('keeps gain/loss color on ROI/PnL only — Win% and MDD are neutral, MDD has no arrow', () => {
    render(
      <TraderMobileRow trader={trader} rank={9} language="en" parseSourceInfo={parseSourceInfo} />
    )
    const link = screen.getByRole('link')

    expect(link.querySelector('.mrow-m-roi')?.innerHTML).toContain('accent-success')
    expect(link.querySelector('.mrow-m-win')?.innerHTML).not.toContain('accent-success')
    expect(link.querySelector('.mrow-m-mdd')?.innerHTML).not.toContain('accent-error')
    expect(link.querySelector('.mrow-m-mdd')).not.toHaveTextContent('▼')
    expect(link).not.toHaveClass('mrow-top')
  })

  it('persists the secondary-metric choice and exposes it on <html> for the CSS', () => {
    render(<MobileRankHeader />)
    const select = screen.getByRole('combobox', { name: 'rankingMobileMetricLabel' })

    expect(select).toHaveValue('roi')
    fireEvent.change(select, { target: { value: 'mdd' } })
    expect(localStorage.getItem(LS_KEY_MOBILE_METRIC)).toBe('mdd')
    expect(document.documentElement.getAttribute(MOBILE_METRIC_ATTR)).toBe('mdd')
  })

  it('restores a stored choice on mount', () => {
    localStorage.setItem(LS_KEY_MOBILE_METRIC, 'pnl')
    render(<MobileRankHeader />)

    expect(screen.getByRole('combobox')).toHaveValue('pnl')
    expect(document.documentElement.getAttribute(MOBILE_METRIC_ATTR)).toBe('pnl')
  })
})

describe('Desktop metric cells — Score-primary hierarchy', () => {
  it('renders Win% and MDD as neutral supporting stats (no green win, no red ▼ drawdown)', () => {
    const { container } = render(
      <div>
        <TraderMetricCells
          trader={{ ...trader, win_rate: 75 }}
          rank={8}
          language="en"
          getPnLTooltipFn={() => ''}
          t={(key) => key}
        />
      </div>
    )
    const win = container.querySelector('.col-winrate') as HTMLElement
    const mdd = container.querySelector('.col-mdd') as HTMLElement

    expect(win.innerHTML).toContain('var(--color-text-secondary)')
    expect(win.innerHTML).not.toContain('accent-success')
    expect(mdd).toHaveTextContent('-12.3%')
    expect(mdd).not.toHaveTextContent('▼')
    expect(mdd.innerHTML).not.toContain('accent-error')
    // ROI keeps its sign color and direction arrow.
    const roi = container.querySelector('.roi-cell') as HTMLElement
    expect(roi.innerHTML).toContain('accent-success')
    expect(roi).toHaveTextContent('▲')
  })

  it('without a sort handler (SSR-equivalent) the trader column stays a static label', () => {
    render(<MobileRankHeader />)
    expect(screen.queryByTestId('mobile-rank-sort-select')).toBeNull()
    expect(screen.getByTestId('mobile-rank-header')).toHaveTextContent('trader')
  })

  it('keeps column labels unique: the sort picker is a pill, not a column name (#696)', () => {
    render(<MobileRankHeader sortColumn="score" sortDir="desc" onSortChange={jest.fn()} />)
    const header = screen.getByTestId('mobile-rank-header')
    const cells = Array.from(header.children).map((c) => c.firstChild?.textContent)
    expect(cells[1]).toBe('trader')
    expect(header.querySelector('.mrow-head-sort-pill')).toHaveTextContent('rankingMobileSortShort')
    // Exactly one "score" label, carrying the active sort direction.
    expect(header.querySelector('.mrow-head-score')).toHaveTextContent('score↓')
    expect(cells.filter((label) => label === 'score')).toHaveLength(1)
    expect(header.querySelector('.mrow-head-trader-label')).toHaveTextContent(/^trader$/)
  })

  it('offers a single picker: with a sort handler the metric label is plain text (#907)', () => {
    render(<MobileRankHeader sortColumn="score" sortDir="desc" onSortChange={jest.fn()} />)
    const header = screen.getByTestId('mobile-rank-header')

    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getByRole('combobox')).toHaveAccessibleName('rankingMobileSortLabel')
    expect(screen.queryByTestId('mobile-rank-metric-select')).toBeNull()
    // The metric column keeps its label, without a dropdown caret.
    expect(header.querySelector('.mrow-head-metric .mrow-m-roi')).toHaveTextContent('roi')
    expect(header.querySelector('.mrow-head-metric svg')).toBeNull()
  })

  it('without a sort handler the metric picker is the single control (#907)', () => {
    render(<MobileRankHeader />)
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
    expect(screen.getByRole('combobox')).toHaveAccessibleName('rankingMobileMetricLabel')
  })

  it('sorting by a metric also shows that metric in the metric column (#696)', () => {
    const onSortChange = jest.fn()
    render(<MobileRankHeader sortColumn="score" sortDir="desc" onSortChange={onSortChange} />)
    fireEvent.change(screen.getByTestId('mobile-rank-sort-select'), {
      target: { value: 'pnl:desc' },
    })
    expect(onSortChange).toHaveBeenCalledWith('pnl', 'desc')
    expect(document.documentElement.getAttribute(MOBILE_METRIC_ATTR)).toBe('pnl')
    expect(localStorage.getItem(LS_KEY_MOBILE_METRIC)).toBe('pnl')
  })

  it('keeps an off-list current sort (e.g. sortino from a URL) selectable', () => {
    render(<MobileRankHeader sortColumn="sortino" sortDir="asc" onSortChange={jest.fn()} />)
    expect(screen.getByTestId('mobile-rank-sort-select')).toHaveValue('sortino:asc')
  })

  describe('ROI basis qualifier (#1033)', () => {
    const renderRow = (row: Trader) =>
      render(
        <RankingPeriodContext.Provider value="30D">
          <TraderMobileRow trader={row} rank={2} language="en" parseSourceInfo={parseSourceInfo} />
        </RankingPeriodContext.Provider>
      )

    it('stacks the qualifier under an Arena-computed ROI so neither is clipped', () => {
      renderRow({ ...trader, id: '0xgt', source: 'gtrade', roi_basis: 'peak_open_collateral_usd' })
      const cell = screen.getByRole('link').querySelector('.mrow-m-roi')!
      expect(cell).toHaveClass('mrow-m-stacked')
      expect(cell.querySelector('[data-roi-basis="peak_open_collateral_usd"]')).not.toBeNull()
    })

    it('keeps the single-line cell for an exchange ROI, an unknown basis, or no ROI', () => {
      for (const row of [
        { ...trader },
        { ...trader, roi_basis: 'something_else' },
        { ...trader, roi: null as unknown as number, roi_basis: 'peak_open_collateral_usd' },
      ]) {
        const { unmount } = renderRow(row as Trader)
        const cell = screen.getByRole('link').querySelector('.mrow-m-roi')!
        expect(cell).not.toHaveClass('mrow-m-stacked')
        expect(cell.querySelector('[data-roi-basis]')).toBeNull()
        unmount()
      }
    })
  })

  describe('"All-time" chip (#847)', () => {
    const hyperliquid: Trader = { ...trader, id: '0xabc', source: 'hyperliquid' }
    const renderRow = (period: '90D' | '30D') =>
      render(
        <RankingPeriodContext.Provider value={period}>
          <TraderMobileRow
            trader={hyperliquid}
            rank={2}
            language="en"
            parseSourceInfo={parseSourceInfo}
          />
        </RankingPeriodContext.Provider>
      )

    it('sits under the ROI it qualifies, not in the source-tag line next to the Score', () => {
      renderRow('90D')
      const link = screen.getByRole('link')
      const badge = screen.getByTestId('alltime-90d-badge')

      expect(link.querySelector('.mrow-m-roi')).toContainElement(badge)
      expect(link.querySelector('.mrow-m-roi')).toHaveClass('mrow-m-stacked')
      expect(link.querySelector('.mrow-tag')).not.toContainElement(badge)
      expect(link.querySelector('.mrow-score-cell')).not.toContainElement(badge)
    })

    it('is absent, with a single-line metric cell, outside the 90D board', () => {
      renderRow('30D')

      expect(screen.queryByTestId('alltime-90d-badge')).not.toBeInTheDocument()
      expect(screen.getByRole('link').querySelector('.mrow-m-roi')).not.toHaveClass(
        'mrow-m-stacked'
      )
    })

    it('clips a long source tag instead of letting it run over the Score column', () => {
      const css = getCriticalCss().replace(/\s+/g, '')
      const tagRule = css.match(/\.mrow-tag\{[^}]*\}/)?.[0] ?? ''

      expect(tagRule).toContain('max-width:100%')
      expect(tagRule).toContain('overflow:hidden')
      expect(tagRule).toContain('text-overflow:ellipsis')
      expect(css).toContain('.mrow.mrow-m-stacked{flex-direction:column;')
    })
  })

  describe('a blank the exchange itself explains (#1128)', () => {
    const renderRow = (overrides: Partial<Trader>) => {
      render(
        <TraderMobileRow
          trader={{ ...trader, ...overrides }}
          rank={5}
          language="en"
          parseSourceInfo={parseSourceInfo}
        />
      )
      return screen.getByRole('link')
    }

    it('labels a drawdown the exchange never publishes instead of a dash', () => {
      const link = renderRow({ source: 'okx_futures', max_drawdown: null })
      const label = link.querySelector('.mrow-m-mdd [data-field-gap="not_provided"]')

      expect(label).toHaveTextContent('fieldNotProvidedShort')
      expect(link.querySelector('.mrow-m-mdd')).not.toHaveTextContent('—')
    })

    it('says "no period" where the exchange shows one lifetime win rate', () => {
      const link = renderRow({ source: 'binance_spot', win_rate: null })

      expect(link.querySelector('.mrow-m-win [data-field-gap="not_per_window"]')).toHaveTextContent(
        'fieldNotPerWindowShort'
      )
    })

    it('keeps a plain dash for a gap that is ours, and for an unassessed platform', () => {
      for (const source of ['binance_futures', 'not_assessed']) {
        const link = renderRow({ source, win_rate: null, max_drawdown: null })

        expect(link.querySelector('.mrow-m-win')).toHaveTextContent('—')
        expect(link.querySelector('.mrow-m-mdd')).toHaveTextContent('—')
        expect(link.querySelector('[data-field-gap]')).toBeNull()
        link.remove()
      }
    })

    it('never labels a shown value, a rejected value or a holder wallet', () => {
      const shown = renderRow({ source: 'okx_futures', max_drawdown: 9 })
      expect(shown.querySelector('.mrow-m-mdd')).toHaveTextContent('-9.0%')
      expect(shown.querySelector('[data-field-gap]')).toBeNull()
      shown.remove()

      // #774: a 0% win rate while profitable is rejected, not "not provided".
      const rejected = renderRow({ source: 'binance_spot', win_rate: 0, pnl: 500 })
      expect(rejected.querySelector('.mrow-m-win [data-field-gap]')).toBeNull()
      expect(rejected.querySelector('.mrow-m-win')).toHaveTextContent('—')
      rejected.remove()

      const holder = renderRow({ source: 'binance_spot', win_rate: null, trades_count: 0 })
      expect(holder.querySelector('.mrow-m-win')).toHaveTextContent('holderBadge')
      expect(holder.querySelector('.mrow-m-win [data-field-gap]')).toBeNull()
    })
  })
})
