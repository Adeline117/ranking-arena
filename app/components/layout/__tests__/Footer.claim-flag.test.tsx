/**
 * Launch scope (#1594): the footer links to /claim only while the claim flag
 * is on.
 */
import React from 'react'
import { render } from '@testing-library/react'

const mockFeatures = { social: false, claim: false, checkout: false }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))
jest.mock('../../Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}))
jest.mock('next/link', () => {
  const MockLink = ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  )
  MockLink.displayName = 'MockLink'
  return MockLink
})

import Footer from '../Footer'

function footerHrefs(): string[] {
  const { container } = render(<Footer />)
  return Array.from(container.querySelectorAll('a')).map((link) => link.getAttribute('href') ?? '')
}

describe('Footer and the claim flag', () => {
  it('has no /claim link while claim is off, and keeps pricing', () => {
    mockFeatures.claim = false
    const hrefs = footerHrefs()
    expect(hrefs.some((href) => href.startsWith('/claim'))).toBe(false)
    expect(hrefs).toContain('/pricing')
  })

  it('links to /claim while claim is on', () => {
    mockFeatures.claim = true
    expect(footerHrefs()).toContain('/claim')
  })
})
