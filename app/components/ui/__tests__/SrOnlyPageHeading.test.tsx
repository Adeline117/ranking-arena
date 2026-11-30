import { render, screen } from '@testing-library/react'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (k: string) => `t:${k}` }),
}))

import SrOnlyPageHeading from '../SrOnlyPageHeading'

describe('SrOnlyPageHeading', () => {
  it('renders a visually hidden h1 with the given text', () => {
    render(<SrOnlyPageHeading text="My post" fallbackKey="postDetail" />)
    const h = screen.getByRole('heading', { level: 1, name: 'My post' })
    expect(h).toHaveClass('sr-only')
  })

  it('falls back to the translated key when text is empty', () => {
    render(<SrOnlyPageHeading text="  " fallbackKey="hot" />)
    expect(screen.getByRole('heading', { level: 1, name: 't:hot' })).toBeInTheDocument()
  })
})
