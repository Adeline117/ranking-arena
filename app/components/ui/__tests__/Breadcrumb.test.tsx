import { render, screen } from '@testing-library/react'
import Breadcrumb from '../Breadcrumb'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

describe('Breadcrumb link spacing (#907)', () => {
  it('sizes every link to its label: no minimum width, tap height kept', () => {
    render(<Breadcrumb items={[{ label: 'Rankings', href: '/rankings' }, { label: 'Aptt' }]} />)

    const links = screen.getAllByRole('link')
    expect(links.map((link) => link.textContent)).toEqual(['home', 'Rankings'])
    for (const link of links) {
      expect(link.style.minWidth).toBe('0')
      expect(link.style.minHeight).toBe('44px')
    }
    expect(screen.getByText('Aptt')).toHaveAttribute('aria-current', 'page')
  })

  it('names the breadcrumb landmark through the translation key (#1577)', () => {
    render(<Breadcrumb items={[{ label: 'Home', href: '/' }, { label: 'Here' }]} />)

    expect(screen.getByRole('navigation', { name: 'breadcrumbNav' })).toBeInTheDocument()
  })
})
