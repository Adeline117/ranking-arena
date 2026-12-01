import { render } from '@testing-library/react'
import { CompareIcon } from '../Icons'

describe('CompareIcon (#696)', () => {
  it('draws swap arrows, not two hollow bars that read as missing-glyph boxes', () => {
    const { container } = render(<CompareIcon size={11} />)
    const svg = container.querySelector('svg')!
    expect(svg.querySelectorAll('rect')).toHaveLength(0)
    expect(svg.querySelectorAll('path')).toHaveLength(4)
    expect(svg).toHaveAttribute('aria-hidden', 'true')
  })
})
