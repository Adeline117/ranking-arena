import { render } from '@testing-library/react'
import { SectionCard } from '../shared'

describe('SectionCard', () => {
  it('leaves room for the sticky top nav when scrolled into view (#1696)', () => {
    const { container } = render(
      <SectionCard id="privacy" title="Privacy">
        body
      </SectionCard>
    )
    const card = container.querySelector('#privacy') as HTMLElement
    expect(card.style.scrollMarginTop).toBe('80px')
  })
})
