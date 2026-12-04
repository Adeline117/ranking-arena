import React from 'react'
import { render, screen } from '@testing-library/react'

// Mock LanguageProvider
jest.mock('../../Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    language: 'en',
    t: (key: string) => key,
  }),
}))

// Mock next/link
jest.mock('next/link', () => {
  const MockLink = ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  )
  MockLink.displayName = 'MockLink'
  return MockLink
})

import Footer from '../Footer'

describe('Footer', () => {
  it('renders without crashing', () => {
    const { container } = render(<Footer />)
    expect(container.querySelector('footer')).toBeInTheDocument()
  })

  it('contains navigation links', () => {
    render(<Footer />)
    const links = screen.getAllByRole('link')
    expect(links.length).toBeGreaterThan(0)
  })

  it('contains copyright year', () => {
    const { container } = render(<Footer />)
    const year = new Date().getFullYear().toString()
    expect(container.textContent).toContain(year)
  })

  it('contains social links', () => {
    render(<Footer />)
    const links = screen.getAllByRole('link')
    const socialHrefs = links
      .map((l) => l.getAttribute('href'))
      .filter((h) => h?.includes('x.com') || h?.includes('mailto:'))
    expect(socialHrefs.length).toBeGreaterThan(0)
  })

  // #906: the community column used to hold a single link.
  it('lists both community surfaces', () => {
    render(<Footer />)
    expect(screen.getByRole('link', { name: 'hot' })).toHaveAttribute('href', '/hot')
    expect(screen.getByRole('link', { name: 'footerGroups' })).toHaveAttribute('href', '/groups')
  })

  // #874: the risk paragraph was rendered twice in a row.
  it('shows the risk notice once', () => {
    render(<Footer />)
    expect(screen.getAllByText('footerDisclaimerText')).toHaveLength(1)
  })

  // /disclaimer was merged into the terms page; the footer links to the section.
  it('links the disclaimer entry to the terms section', () => {
    render(<Footer />)
    expect(screen.getByRole('link', { name: 'footerDisclaimer' })).toHaveAttribute(
      'href',
      '/terms#disclaimer'
    )
  })
})
