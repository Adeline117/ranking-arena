import { fireEvent, render, screen, within } from '@testing-library/react'
import WeeklyArenaClient, { rankWeeklyRows } from '../WeeklyArenaClient'
import type { WeeklyLeaderRow, WeeklyLeaders } from '@/lib/data/serving/weekly-leaders'

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) =>
      (
        ({
          sortBy: 'Sort by',
          weeklyArenaTitle: 'Weekly Arena',
          weeklyArenaSubtitle: 'Pooled leaderboard',
          weeklyArenaColRank: 'Rank',
          weeklyArenaColTrader: 'Trader',
          weeklyArenaColExchange: 'Exchange',
          weeklyArenaColRoi: 'ROI',
          weeklyArenaColPnl: 'PnL',
          weeklyArenaColWinRate: 'Win Rate',
          weeklyArenaColAsOf: 'Updated',
          weeklyArenaNote: 'Note',
          weeklyArenaRoiCapped: '≥10,000%',
          share: 'Share',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/common/DerivedBoardBadge', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/app/components/common/ProvenanceFooter', () => ({
  __esModule: true,
  default: () => null,
}))

jest.mock('@/lib/utils/date', () => ({
  formatTimeAgo: (value: string) => value,
}))

function weeklyRow(
  source: string,
  exchangeTraderId: string,
  nickname: string,
  overrides: Partial<WeeklyLeaderRow> = {}
): WeeklyLeaderRow {
  return {
    source,
    exchangeSlug: source,
    exchangeName: `${source} Exchange`,
    productType: 'futures',
    exchangeTraderId,
    nickname,
    traderKind: 'human',
    avatarSrc: null,
    sourceRank: null,
    roi: 0,
    pnl: null,
    winRate: null,
    provenance: {
      source,
      asOf: '2026-07-29T00:00:00.000Z',
      derived: false,
    },
    ...overrides,
  }
}

function weeklyData(rows: WeeklyLeaderRow[]): WeeklyLeaders {
  return { nonLegacyCount: 5, rows, bitmart: null }
}

function tableOrder(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('tbody [data-trader-name]')).map(
    (node) => node.getAttribute('data-trader-name') ?? ''
  )
}

function tableRow(container: HTMLElement, traderName: string): HTMLTableRowElement {
  const trader = container.querySelector(`[data-trader-name="${traderName}"]`)
  const row = trader?.closest('tr')
  if (!(row instanceof HTMLTableRowElement)) {
    throw new Error(`Missing table row for ${traderName}`)
  }
  return row
}

function rankCell(container: HTMLElement, traderName: string): HTMLTableCellElement {
  const cell = tableRow(container, traderName).cells[0]
  if (!(cell instanceof HTMLTableCellElement)) {
    throw new Error(`Missing rank cell for ${traderName}`)
  }
  return cell
}

function podiumNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.weekly-podium-card [title]')).map(
    (node) => node.getAttribute('title') ?? ''
  )
}

function expectOfficialRanks(container: HTMLElement) {
  // #821: the top 3 appear once, on the podium; the table continues at #4.
  expect(podiumNames(container)).toEqual(['Mike', 'Zulu', 'Alpha'])
  for (const name of ['Mike', 'Zulu', 'Alpha']) {
    expect(container.querySelector(`tbody [data-trader-name="${name}"]`)).toBeNull()
  }
  expect(rankCell(container, 'Echo')).toHaveTextContent(/^4$/)
  expect(rankCell(container, 'Kilo')).toHaveTextContent(/^5$/)
  expect(rankCell(container, 'Bravo')).toHaveTextContent(/^6$/)
}

describe('WeeklyArenaClient pooled rank authority', () => {
  it('computes ROI rank once with an identity tie-break and preserves it across browsing sorts', () => {
    const rows = [
      weeklyRow('alpha', 'z-id', 'Zulu', {
        exchangeName: 'Bravo Exchange',
        roi: 100,
        pnl: { value: 10, currency: 'USDT' },
        winRate: 40,
        provenance: { source: 'alpha', asOf: '2026-07-25T00:00:00.000Z' },
      }),
      weeklyRow('beta', 'c-id', 'Alpha', {
        exchangeName: 'Alpha Exchange',
        roi: 50,
        pnl: null,
        winRate: 70,
        provenance: { source: 'beta', asOf: '2026-07-24T00:00:00.000Z' },
      }),
      weeklyRow('gamma', 'd-id', 'Echo', {
        exchangeName: 'Charlie Exchange',
        roi: 20,
        // Same sign as the ROI: an opposite-sign PnL would make the ROI a
        // contradiction, which leaves the board (#821 / #907) — covered below.
        pnl: { value: 5, currency: 'USDT' },
        winRate: 55,
        provenance: { source: 'gamma', asOf: '2026-07-27T00:00:00.000Z' },
      }),
      // Same source + ROI as Zulu, but a-id is the lower canonical identity.
      // Input order is deliberately reversed so stable-array order cannot pass.
      weeklyRow('alpha', 'a-id', 'Mike', {
        exchangeName: 'Zulu Exchange',
        roi: 100,
        pnl: { value: 50, currency: 'USDT' },
        winRate: null,
        provenance: { source: 'alpha', asOf: '2026-07-29T00:00:00.000Z' },
      }),
      weeklyRow('kappa', 'k-id', 'Kilo', {
        exchangeName: 'Echo Exchange',
        roi: 15,
        pnl: { value: 300, currency: 'USDT' },
        winRate: 90,
        provenance: { source: 'kappa', asOf: '2026-07-28T00:00:00.000Z' },
      }),
      weeklyRow('delta', 'e-id', 'Bravo', {
        exchangeName: 'Delta Exchange',
        roi: 10,
        pnl: { value: 999, currency: 'USDT' },
        winRate: 10,
        provenance: { source: 'delta', asOf: '2026-07-26T00:00:00.000Z' },
      }),
    ]

    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)

    // Official pooled order: ROI DESC, then `${source}:${exchangeTraderId}` ASC.
    expectOfficialRanks(container)
    expect(container.querySelectorAll('.weekly-podium-card')).toHaveLength(3)

    // #821: the table opens in official rank order, marked as the active sort.
    expect(tableOrder(container)).toEqual(['Echo', 'Kilo', 'Bravo'])
    expect(screen.getByRole('button', { name: 'Sort by Rank' }).closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending'
    )

    const browsingSorts: Array<{ label: string; first: string }> = [
      { label: 'Trader', first: 'Bravo' },
      { label: 'Exchange', first: 'Echo' },
      { label: 'PnL', first: 'Bravo' },
      { label: 'Win Rate', first: 'Kilo' },
      { label: 'Updated', first: 'Kilo' },
      { label: 'ROI', first: 'Echo' },
      { label: 'Rank', first: 'Echo' },
    ]

    for (const { label, first } of browsingSorts) {
      fireEvent.click(screen.getByRole('button', { name: `Sort by ${label}` }))
      expect(tableOrder(container)[0]).toBe(first)
      expectOfficialRanks(container)
    }
  })

  it('excludes invalid ROI and treats null or non-finite secondary metrics as unknown-last', () => {
    const podiumRow = (id: string) =>
      weeklyRow('podium', id, `Podium ${id}`, {
        roi: 1_000,
        pnl: { value: 5_000, currency: 'USDT' },
      })
    const rows = [
      podiumRow('p1'),
      podiumRow('p2'),
      podiumRow('p3'),
      weeklyRow('invalid', 'nan-roi', 'Invalid ROI', { roi: Number.NaN }),
      weeklyRow('invalid', 'infinite-roi', 'Infinite ROI', {
        roi: Number.POSITIVE_INFINITY,
      }),
      weeklyRow('alpha', 'invalid-secondary', 'Invalid Secondary', {
        roi: 30,
        pnl: { value: Number.NaN, currency: 'USDT' },
        winRate: Number.POSITIVE_INFINITY,
      }),
      weeklyRow('beta', 'null-secondary', 'Null Secondary', {
        roi: 20,
        pnl: null,
        winRate: null,
      }),
      weeklyRow('gamma', 'valid-high', 'Valid High', {
        roi: 10,
        pnl: { value: 100, currency: 'USDT' },
        winRate: 80,
      }),
      weeklyRow('delta', 'valid-low', 'Valid Low', {
        roi: 5,
        // Same sign as the ROI, so the row stays on the board (#907).
        pnl: { value: 40, currency: 'USDT' },
        winRate: 10,
      }),
    ]

    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)

    expect(screen.queryByText('Invalid ROI')).not.toBeInTheDocument()
    expect(screen.queryByText('Infinite ROI')).not.toBeInTheDocument()
    expect(rankCell(container, 'Invalid Secondary')).toHaveTextContent(/^4$/)
    expect(rankCell(container, 'Null Secondary')).toHaveTextContent(/^5$/)
    expect(rankCell(container, 'Valid High')).toHaveTextContent(/^6$/)
    expect(rankCell(container, 'Valid Low')).toHaveTextContent(/^7$/)

    const invalidCells = within(tableRow(container, 'Invalid Secondary')).getAllByRole('cell')
    expect(invalidCells[4]).toHaveTextContent('—')
    expect(invalidCells[5]).toHaveTextContent('—')

    for (const label of ['PnL', 'Win Rate']) {
      const button = screen.getByRole('button', { name: `Sort by ${label}` })

      fireEvent.click(button) // default DESC
      expect(tableOrder(container).slice(0, 2)).toEqual(['Valid High', 'Valid Low'])
      expect(tableOrder(container).slice(-2).sort()).toEqual([
        'Invalid Secondary',
        'Null Secondary',
      ])

      fireEvent.click(button) // ASC
      expect(tableOrder(container).slice(0, 2)).toEqual(['Valid Low', 'Valid High'])
      expect(tableOrder(container).slice(-2).sort()).toEqual([
        'Invalid Secondary',
        'Null Secondary',
      ])
    }
  })
})

describe('WeeklyArenaClient podium eligibility (#785)', () => {
  const usdt = (value: number) => ({ value, currency: 'USDT' as const })
  const rows = [
    weeklyRow('a', 'capped', 'Capped', { roi: 10_000, pnl: usdt(80_000) }),
    weeklyRow('b', 'tiny', 'Tiny', { roi: 4_000, pnl: usdt(400) }),
    weeklyRow('c', 'nopnl', 'NoPnl', { roi: 3_000, pnl: null }),
    weeklyRow('d', 'one', 'One', { roi: 900, pnl: usdt(5_000) }),
    weeklyRow('e', 'two', 'Two', { roi: 800, pnl: usdt(1_000) }),
    weeklyRow('f', 'three', 'Three', { roi: 700, pnl: usdt(20_000) }),
    weeklyRow('g', 'four', 'Four', { roi: 600, pnl: usdt(20_000) }),
  ]

  it('takes the top 3 from eligible rows and ranks the others after, keeping every row', () => {
    const ranked = rankWeeklyRows(rows)
    expect(ranked.map((r) => r.nickname)).toEqual([
      'One',
      'Two',
      'Three',
      'Capped',
      'Tiny',
      'NoPnl',
      'Four',
    ])
    expect(ranked.map((r) => r.pooledRank)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('renders the eligible podium and shows a capped ROI as ≥10,000%', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const podium = Array.from(container.querySelectorAll('.weekly-podium-card'))
    expect(podium.map((card) => card.textContent)).toEqual([
      expect.stringContaining('One'),
      expect.stringContaining('Two'),
      expect.stringContaining('Three'),
    ])
    expect(rankCell(container, 'Capped')).toHaveTextContent(/^[^#\d]*4$/)
    expect(tableRow(container, 'Capped')).toHaveTextContent('≥10,000%')
    expect(tableRow(container, 'Tiny')).not.toHaveTextContent('≥10,000%')
  })

  it('fills the top 3 in ROI order when fewer than 3 rows are eligible', () => {
    const ranked = rankWeeklyRows([rows[0], rows[1], rows[3]])
    expect(ranked.map((r) => r.nickname)).toEqual(['One', 'Capped', 'Tiny'])
  })
})

describe('WeeklyArenaClient ROI/PnL contradiction (#821)', () => {
  const usdt = (value: number) => ({ value, currency: 'USDT' as const })
  const rows = [
    weeklyRow('a', 'one', 'One', { roi: 2_241, pnl: usdt(11_200) }),
    weeklyRow('b', 'two', 'Two', { roi: 1_544, pnl: usdt(1_900) }),
    weeklyRow('c', 'three', 'Three', { roi: 1_350, pnl: usdt(6_800) }),
    weeklyRow('d', 'ai', 'AI Trader', { roi: 10_000, pnl: usdt(-14_100) }),
    weeklyRow('e', 'whale', 'Vip Whale', { roi: 10_000, pnl: usdt(-17_600) }),
    weeklyRow('f', 'capped', 'Capped', { roi: 10_000, pnl: usdt(3_400) }),
    weeklyRow('g', 'codex', 'Codex', { roi: 996, pnl: usdt(-10.6) }),
    weeklyRow('h', 'small', 'Small', { roi: 50, pnl: usdt(20) }),
  ]

  it('leaves rows whose ROI and PnL disagree in sign off the ROI board (#907)', () => {
    const ranked = rankWeeklyRows(rows)
    expect(ranked.map((r) => r.nickname)).toEqual(['One', 'Two', 'Three', 'Capped', 'Small'])
    // Ranks stay contiguous: the removed rows leave no gap.
    expect(ranked.map((r) => r.pooledRank)).toEqual([1, 2, 3, 4, 5])
  })

  it('never puts a contradictory row on the podium, even when too few rows are eligible', () => {
    const ranked = rankWeeklyRows([rows[3], rows[7]])
    expect(ranked.map((r) => r.nickname)).toEqual(['Small'])
    const { container } = render(<WeeklyArenaClient data={weeklyData([rows[3], rows[7]])} />)
    const podium = Array.from(container.querySelectorAll('.weekly-podium-card'))
    expect(podium).toHaveLength(1)
    expect(podium[0]).toHaveTextContent('Small')
    expect(container).not.toHaveTextContent('AI Trader')
  })

  it('renders no row, podium card or "—" ROI for a ROI that contradicts the PnL', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    for (const name of ['AI Trader', 'Vip Whale', 'Codex']) {
      expect(container.querySelector(`[data-trader-name="${name}"]`)).toBeNull()
      expect(container).not.toHaveTextContent(name)
    }
    expect(tableOrder(container)).toEqual(['Capped', 'Small'])
    expect(rankCell(container, 'Capped')).toHaveTextContent(/^4$/)
    expect(rankCell(container, 'Small')).toHaveTextContent(/^5$/)
    expect(tableRow(container, 'Capped')).toHaveTextContent('≥10,000%')
    // Every listed row has a ROI: no "—" in the ROI column.
    for (const name of tableOrder(container)) {
      expect(within(tableRow(container, name)).getAllByRole('cell')[3]).not.toHaveTextContent('—')
    }

    // Sorting by ROI works on the listed rows only.
    fireEvent.click(screen.getByRole('button', { name: 'Sort by ROI' }))
    expect(tableOrder(container)).toEqual(['Capped', 'Small'])
    fireEvent.click(screen.getByRole('button', { name: 'Sort by ROI' }))
    expect(tableOrder(container)).toEqual(['Small', 'Capped'])
  })
})

describe('WeeklyArenaClient podium and table agree (#821)', () => {
  const usdt = (value: number) => ({ value, currency: 'USDT' as const })
  // Live shape on 2026-12-02: capped / small-PnL rows out-ROI the podium.
  const rows = [
    weeklyRow('binance', 'cs', 'Changsheng', { roi: 2_241.86, pnl: usdt(11_200) }),
    weeklyRow('bitget', 'hj', 'Huangjin', { roi: 1_544.71, pnl: usdt(1_900) }),
    weeklyRow('binance', 'pf', 'Pengfei', { roi: 1_350.46, pnl: usdt(6_800) }),
    weeklyRow('bitget', 'aq', 'AureoQuant', { roi: 10_000, pnl: usdt(123.7) }),
    weeklyRow('bitunix', 'pg', 'pink girl', { roi: 9_852.69, pnl: usdt(118.2) }),
    weeklyRow('binance', 'jy', 'Jiaoyi', { roi: 1_575.34, pnl: usdt(898.9) }),
    weeklyRow('binance', 'qg', 'Qiangge', { roi: 1_314.9, pnl: usdt(6_600) }),
  ]

  it('lists each trader once: podium first, then the table from #4 in official order', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    expect(podiumNames(container)).toEqual(['Changsheng', 'Huangjin', 'Pengfei'])
    expect(tableOrder(container)).toEqual(['AureoQuant', 'pink girl', 'Jiaoyi', 'Qiangge'])
    expect(tableOrder(container).map((name) => rankCell(container, name).textContent)).toEqual([
      '4',
      '5',
      '6',
      '7',
    ])
    // No medal is repeated in the table.
    expect(container.querySelector('tbody')).not.toHaveTextContent(/🥇|🥈|🥉/)
  })

  it('explains the podium rule next to the podium and shows each podium PnL', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const grid = container.querySelector('.weekly-podium-grid')
    expect(grid?.nextElementSibling).toHaveClass('weekly-podium-rule')
    expect(grid?.nextElementSibling).toHaveTextContent('weeklyArenaPodiumRule')
    expect(
      Array.from(container.querySelectorAll('.weekly-podium-pnl')).map((n) => n.textContent)
    ).toEqual(['▲+11.2K USDT', '▲+1.9K USDT', '▲+6.8K USDT'])
  })

  it('hides the table when every trader is on the podium', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows.slice(0, 3))} />)
    expect(container.querySelectorAll('.weekly-podium-card')).toHaveLength(3)
    expect(container.querySelector('table')).toBeNull()
  })
})

describe('WeeklyArenaClient on a phone (#696)', () => {
  it('marks the exchange column phone-hideable, carries its logo inline and shows a swipe hint', () => {
    const podiumRow = (id: string) =>
      weeklyRow('podium', id, `Podium ${id}`, {
        roi: 500,
        pnl: { value: 5_000, currency: 'USDT' },
      })
    const rows = [
      podiumRow('p1'),
      podiumRow('p2'),
      podiumRow('p3'),
      weeklyRow('alpha', 'a-id', 'Mike', { roi: 12 }),
    ]
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const row = tableRow(container, 'Mike')
    // Rank, trader, [exchange: hidden ≤767px], ROI …
    expect(row.cells[2]).toHaveClass('wka-col-exchange')
    expect(container.querySelector('thead th.wka-col-exchange')).not.toBeNull()
    expect(row.cells[1].querySelector('.wka-exch-inline')).not.toBeNull()
    expect(container.querySelector('.wka-scroll-hint')).toHaveTextContent('tableSwipeHint')
    // Frozen columns narrow through CSS vars on phones, desktop defaults intact.
    expect(row.cells[1].style.left).toBe('var(--wka-rank-w, 64px)')
    expect(container.querySelector('style')?.textContent).toContain('--wka-rank-w: 44px')
  })
})

describe('WeeklyArenaClient avatar and exchange logo placeholders (#875)', () => {
  const podiumRow = (id: string) =>
    weeklyRow('podium', id, `Podium ${id}`, { roi: 500, pnl: { value: 5_000, currency: 'USDT' } })
  const rows = [
    podiumRow('p1'),
    podiumRow('p2'),
    podiumRow('p3'),
    weeklyRow('mexc', 'm-id', 'Mexctrader-2C1NXc', {
      roi: 12,
      exchangeName: 'MEXC',
      avatarSrc: 'https://example.test/avatar.png',
    }),
    weeklyRow('lbank', 'l-id', 'Vip Whale', { roi: 11, exchangeName: 'LBank' }),
  ]
  const slot = (cell: Element, kind: string) =>
    cell.querySelector(`[data-image-slot="${kind}"]`) as HTMLElement
  const initialOf = (el: HTMLElement) =>
    el.querySelector('[data-image-initial]')?.textContent ?? null

  it('shows the trader initial while an avatar is still loading and after it fails', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const avatar = slot(tableRow(container, 'MEXC #2C1NXc').cells[1], 'avatar')
    expect(initialOf(avatar)).toBe('M')
    expect(avatar.querySelector('img')).not.toBeNull()

    fireEvent.error(avatar.querySelector('img')!)
    expect(avatar.querySelector('img')).toBeNull()
    expect(initialOf(avatar)).toBe('M')
  })

  it('hides the initial once the avatar has loaded', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const avatar = slot(tableRow(container, 'MEXC #2C1NXc').cells[1], 'avatar')
    fireEvent.load(avatar.querySelector('img')!)
    expect(initialOf(avatar)).toBeNull()
    expect(avatar.querySelector('img')).not.toBeNull()
  })

  it('renders the initial without an image request for a row that has no avatar', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const avatar = slot(tableRow(container, 'Vip Whale').cells[1], 'avatar')
    expect(initialOf(avatar)).toBe('V')
    expect(avatar.querySelector('img')).toBeNull()
  })

  it('backs every exchange logo with the exchange initial until it loads, and keeps it on failure', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const row = tableRow(container, 'Vip Whale')
    // Phone inline logo (trader cell) and the desktop exchange column.
    for (const cell of [row.cells[1], row.cells[2]]) {
      const logo = slot(cell, 'exchange-logo')
      expect(initialOf(logo)).toBe('L')
      fireEvent.error(logo.querySelector('img')!)
      expect(logo.querySelector('img')).toBeNull()
      expect(initialOf(logo)).toBe('L')
    }
    // The exchange name stays as text next to the desktop logo.
    expect(row.cells[2]).toHaveTextContent('LBank')
  })
})

describe('WeeklyArenaClient trader names (#1506)', () => {
  it('shows exchange-masked UIDs and e-mails the way the other rankings do', () => {
    const rows = [
      weeklyRow('mexc', '85123451', '85*****1', { roi: 30, exchangeName: 'MEXC' }),
      weeklyRow('kucoin', '1020034', 'ama***@gmail.com', { roi: 20, exchangeName: 'KuCoin' }),
      weeklyRow('lbank', 'l-id', 'Vip Whale', { roi: 10, exchangeName: 'LBank' }),
    ]
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)

    expect(container).toHaveTextContent('MEXC #123451')
    expect(container).toHaveTextContent('KuCoin #020034')
    expect(container).toHaveTextContent('Vip Whale')
    expect(container.textContent).not.toContain('85*****1')
    expect(container.textContent).not.toContain('ama***@gmail.com')
  })

  it('sorts the trader column by the name each row shows', () => {
    const rows = [
      weeklyRow('podium', 'p1', 'Podium p1', { roi: 500 }),
      weeklyRow('podium', 'p2', 'Podium p2', { roi: 400 }),
      weeklyRow('podium', 'p3', 'Podium p3', { roi: 300 }),
      weeklyRow('mexc', '85123451', '85*****1', { roi: 30, exchangeName: 'MEXC' }),
      weeklyRow('kucoin', '1020034', 'ama***@gmail.com', { roi: 20, exchangeName: 'KuCoin' }),
      weeklyRow('lbank', 'l-id', 'Vip Whale', { roi: 10, exchangeName: 'LBank' }),
    ]
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)

    fireEvent.click(screen.getByRole('button', { name: 'Sort by Trader' }))

    const names = [...container.querySelectorAll('[data-trader-name]')].map((el) =>
      el.getAttribute('data-trader-name')
    )
    expect(names.filter((n) => !n?.startsWith('Podium'))).toEqual([
      'KuCoin #020034',
      'MEXC #123451',
      'Vip Whale',
    ])
  })
})
