/**
 * #1344: a ranking row whose period figures were assembled from account
 * detail pages says so, on desktop and on the narrow mobile row. The server
 * decides (`period_derived`); the row only reads the flag.
 */
import { render, screen } from '@testing-library/react'
import { TraderInfoCell } from '../TraderInfoCell'
import { TraderMobileRow } from '../MobileRankRows'
import type { Trader } from '../RankingTableTypes'

const mockStrings: Record<string, string> = {
  rowDerivedPeriod: 'From detail pages',
  traderDataSourceDerivedTip: 'The exchange has no leaderboard for this period.',
}
let mockTranslate = (key: string) => mockStrings[key] ?? key
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => mockTranslate(key), language: 'en' }),
}))
jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

const trader: Trader = {
  id: 'row-1',
  handle: 'Row',
  source: 'btcc',
  roi: 12,
  pnl: 300,
  win_rate: 55,
  trades_count: 40,
  followers: 0,
  arena_score: 70,
  rank: 3,
  source_as_of: '2026-12-15T10:00:00.000Z',
}

function renderDesktop(overrides: Partial<Trader>) {
  return render(
    <TraderInfoCell
      trader={{ ...trader, ...overrides }}
      rank={3}
      displayName="Row"
      isAddress={false}
      traderHandle="Row"
      sourceInfo={{ exchange: 'BTCC', type: 'Futures', typeColor: '#888' } as never}
      searchQuery=""
      language="en"
      tradingStyleInfo={null}
    />
  ).container
}

function renderMobile(overrides: Partial<Trader>) {
  render(
    <TraderMobileRow
      trader={{ ...trader, ...overrides }}
      rank={3}
      language="en"
      parseSourceInfo={() => ({ exchange: 'BTCC', type: 'Futures', typeColor: '#888' }) as never}
    />
  )
  return screen.getByRole('link')
}

describe('desktop row derived-period note', () => {
  it('shows the note with its explanation beside the source and time', () => {
    const container = renderDesktop({ period_derived: true })
    const note = container.querySelector('[data-derived-period]')
    // #1363: only a mark is visible (words wrapped the narrow column); the
    // words are its accessible name and title.
    expect(note?.textContent?.trim()).toBe('ⓘ')
    expect(note).toHaveAccessibleName(/^From detail pages: /)
    // Same explanation as the trader page (traderDataSourceDerivedTip).
    expect(note?.getAttribute('title')).toMatch(
      /^From detail pages: .*no leaderboard for this period/
    )
    expect(note?.parentElement).toContainElement(container.querySelector('time'))
  })

  it('shows nothing when the period is not derived or the flag is absent', () => {
    expect(
      renderDesktop({ period_derived: false }).querySelector('[data-derived-period]')
    ).toBeNull()
    expect(renderDesktop({}).querySelector('[data-derived-period]')).toBeNull()
  })
})

describe('mobile row derived-period mark', () => {
  afterEach(() => {
    mockTranslate = (key: string) => mockStrings[key] ?? key
  })

  it('adds one uncut info mark after the time and names it in the row label', () => {
    const link = renderMobile({ period_derived: true })
    const tag = link.querySelector('.mrow-tag')!
    const mark = tag.querySelector('[data-derived-period]')!

    expect(tag).toHaveClass('mrow-tag-split')
    expect(mark).toHaveClass('mrow-tag-derived')
    expect(tag.querySelector('.mrow-tag-src')).not.toContainElement(mark as HTMLElement)
    // One glyph, so the 56px single-line row does not grow.
    expect(mark.textContent?.trim()).toBe('ⓘ')
    expect(mark.getAttribute('title')).toBe(
      'From detail pages: The exchange has no leaderboard for this period.'
    )
    expect(link.getAttribute('aria-label')).toMatch(/, From detail pages$/)
  })

  it('splits the tag even when the row has no time, so the mark is never cut', () => {
    const link = renderMobile({ period_derived: true, source_as_of: null })
    expect(link.querySelector('.mrow-tag')).toHaveClass('mrow-tag-split')
    expect(link.querySelector('.mrow-tag-derived')).not.toBeNull()
  })

  it('shows nothing for a native period', () => {
    const link = renderMobile({ period_derived: false })
    expect(link.querySelector('[data-derived-period]')).toBeNull()
    expect(link.getAttribute('aria-label')).not.toMatch(/From detail pages/)
  })

  it('shows nothing while the explanation is not translated yet', () => {
    mockTranslate = (key: string) => key
    const link = renderMobile({ period_derived: true })
    expect(link.querySelector('[data-derived-period]')).toBeNull()
  })
})
