import React from 'react'
import { render, screen, within } from '@testing-library/react'

let pathname = '/rankings/exchanges'

jest.mock('next/navigation', () => ({ usePathname: () => pathname }))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/lib/i18n', () => ({ registerFullDict: jest.fn() }))

import RankingsSubNav from '../RankingsSubNav'

// #874: the only thing above the title was the single word "Traders".
describe('rankings breadcrumb', () => {
  it.each([
    ['/rankings/exchanges', 'exchangeRankingsTitle'],
    ['/rankings/weekly', 'rankingsSubNavWeekly'],
  ])('%s shows a trail back to the leaderboard that ends on the page', (path, currentLabel) => {
    pathname = path
    render(<RankingsSubNav />)

    const trail = within(screen.getByRole('navigation', { name: 'breadcrumbNav' }))
    const entries = trail.getAllByRole('listitem').map((item) => item.textContent ?? '')
    expect(entries).toHaveLength(3)
    expect(entries[0]).toContain('home')
    expect(entries[1]).toContain('leaderboardBreadcrumb')
    expect(entries[2]).toContain(currentLabel)
    expect(trail.getByRole('link', { name: 'leaderboardBreadcrumb' })).toHaveAttribute('href', '/')
    expect(trail.getByText(currentLabel)).toHaveAttribute('aria-current', 'page')
    expect(trail.queryByText('rankingsSubNavTraders')).not.toBeInTheDocument()
  })
})
