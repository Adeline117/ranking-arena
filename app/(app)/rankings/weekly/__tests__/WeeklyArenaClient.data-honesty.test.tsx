import { fireEvent, render, screen } from '@testing-library/react'
import WeeklyArenaClient from '../WeeklyArenaClient'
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
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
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
  exchangeTraderId: string,
  overrides: Partial<WeeklyLeaderRow> = {}
): WeeklyLeaderRow {
  return {
    source: 'mexc',
    exchangeSlug: 'mexc',
    exchangeName: 'MEXC',
    productType: 'futures',
    exchangeTraderId,
    nickname: exchangeTraderId,
    traderKind: 'human',
    avatarSrc: null,
    sourceRank: null,
    roi: 10,
    pnl: null,
    winRate: null,
    provenance: { source: 'mexc', asOf: '2026-12-02T08:57:00.000Z', derived: false },
    ...overrides,
  }
}

// Three podium rows so the rows under test land in the table.
const podiumRows = ['p1', 'p2', 'p3'].map((id) =>
  weeklyRow(id, { roi: 900, pnl: { value: 5_000, currency: 'USDT' }, winRate: 60 })
)

function weeklyData(rows: WeeklyLeaderRow[], extra: Partial<WeeklyLeaders> = {}): WeeklyLeaders {
  return { nonLegacyCount: 5, rows: [...podiumRows, ...rows], bitmart: null, ...extra }
}

function winRateCell(container: HTMLElement, traderName: string): HTMLTableCellElement {
  const row = container.querySelector(`[data-trader-name="${traderName}"]`)?.closest('tr')
  if (!(row instanceof HTMLTableRowElement)) throw new Error(`Missing row for ${traderName}`)
  return row.cells[5]
}

function tableOrder(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('tbody [data-trader-name]')).map(
    (node) => node.getAttribute('data-trader-name') ?? ''
  )
}

describe('weekly win rate (#873)', () => {
  const rows = [
    weeklyRow('profit-zero', { roi: 500, pnl: { value: 320, currency: 'USDT' }, winRate: 0 }),
    weeklyRow('loss-zero', { roi: -4, pnl: { value: -12, currency: 'USDT' }, winRate: 0 }),
    weeklyRow('unknown-pnl-zero', { roi: 30, pnl: null, winRate: 0 }),
    weeklyRow('half', { roi: 20, pnl: { value: 50, currency: 'USDT' }, winRate: 50 }),
    weeklyRow('missing', { roi: 10, pnl: { value: 50, currency: 'USDT' }, winRate: null }),
  ]

  it('shows "—" with the reason for a 0% win rate on a profitable week', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const cell = winRateCell(container, 'profit-zero')
    expect(cell).toHaveTextContent(/^—$/)
    expect(cell.querySelector('[title="winRateContradictionRejected"]')).not.toBeNull()
  })

  it('keeps a 0% win rate that the week does not contradict, and never invents one', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    // loss-zero is a losing week (ROI<0, PnL<0): nothing contradicts its 0% win rate.
    expect(winRateCell(container, 'loss-zero')).toHaveTextContent(/^0\.0%$/)
    expect(winRateCell(container, 'unknown-pnl-zero')).toHaveTextContent(/^0\.0%$/)
    expect(winRateCell(container, 'half')).toHaveTextContent(/^50\.0%$/)
    expect(winRateCell(container, 'missing')).toHaveTextContent(/^—$/)
    expect(winRateCell(container, 'missing').querySelector('[title]')).toBeNull()
  })

  it('sorts a contradicted win rate as missing, not as the lowest value', () => {
    const { container } = render(<WeeklyArenaClient data={weeklyData(rows)} />)
    const header = screen.getByRole('button', { name: /weeklyArenaColWinRate/ })
    fireEvent.click(header) // descending
    fireEvent.click(header) // ascending
    const order = tableOrder(container)
    expect(order.slice(0, 2).sort()).toEqual(['loss-zero', 'unknown-pnl-zero'])
    expect(order.slice(-2).sort()).toEqual(['missing', 'profit-zero'])
  })
})

describe('weekly snapshot time (#873)', () => {
  it('states the span of source snapshot times and that it differs from the homepage 7D board', () => {
    const { container } = render(
      <WeeklyArenaClient
        data={weeklyData([
          weeklyRow('late', {
            provenance: { source: 'mexc', asOf: '2026-12-02T11:30:00.000Z', derived: false },
          }),
          weeklyRow('early', {
            provenance: { source: 'mexc', asOf: '2026-12-01T22:05:00.000Z', derived: false },
          }),
        ])}
      />
    )
    const note = container.querySelector('.wka-snapshot-note')
    expect(note).toHaveTextContent('weeklyArenaSnapshotSpan')
    expect(note).toHaveTextContent('weeklyArenaSnapshotDiffers')
    expect(note).not.toHaveTextContent('weeklyArenaSnapshotAt')
  })

  it('states a single snapshot time when all rows share it, and nothing on an empty board', () => {
    const { container, unmount } = render(<WeeklyArenaClient data={weeklyData([])} />)
    expect(container.querySelector('.wka-snapshot-note')).toHaveTextContent('weeklyArenaSnapshotAt')
    unmount()
    const empty = render(
      <WeeklyArenaClient data={{ nonLegacyCount: 5, rows: [], bitmart: null }} />
    )
    expect(empty.container.querySelector('.wka-snapshot-note')).toBeNull()
  })
})
