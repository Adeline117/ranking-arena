/**
 * Launch scope (#1594): the "Exchange public data" chip on a trader profile
 * keeps its text but links nowhere while the claim flag is off.
 */
import React from 'react'
import { render, screen } from '@testing-library/react'

const mockFeatures = { social: false, claim: false, checkout: false }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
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

import DataProvenanceBadge from '../DataProvenanceBadge'

const CLAIM_HREF = '/claim?trader=0xabc&source=hyperliquid&handle=0xabc&step=verify'

describe('DataProvenanceBadge and the claim flag', () => {
  it('renders the tracked chip as plain text while claim is off', () => {
    mockFeatures.claim = false
    const { container } = render(<DataProvenanceBadge claimHref={CLAIM_HREF} />)

    expect(screen.getByRole('img', { name: 'provenanceTracked' })).toBeInTheDocument()
    expect(container.querySelector('a')).toBeNull()
    // The chevron that marks the chip as a link is gone too.
    expect(container.querySelector('polyline')).toBeNull()
  })

  it('links the tracked chip to the claim flow while claim is on', () => {
    mockFeatures.claim = true
    render(<DataProvenanceBadge claimHref={CLAIM_HREF} />)

    expect(screen.getByRole('link')).toHaveAttribute('href', CLAIM_HREF)
  })
})
