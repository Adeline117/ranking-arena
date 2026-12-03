import React from 'react'
import { render, screen, within } from '@testing-library/react'
import zh from '@/lib/i18n/zh'
import en from '@/lib/i18n/en'
import TermsPage from '../terms/page'
import PrivacyPage from '../privacy/page'

let dictionary: Record<string, string> = zh as unknown as Record<string, string>

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => dictionary[key] ?? key }),
}))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))

// #874: section titles already start with their number, and the contents list
// added its own, so every entry read "1. 1. …".
describe.each([
  ['terms', TermsPage],
  ['privacy', PrivacyPage],
])('%s table of contents', (_name, Page) => {
  it.each([
    ['zh', zh],
    ['en', en],
  ])('numbers each entry once (%s)', (_lang, dict) => {
    dictionary = dict as unknown as Record<string, string>
    render(<Page />)

    const toc = screen.getByRole('navigation', { name: dictionary.legalOnThisPage })
    const list = within(toc).getByRole('list')
    const entries = within(list).getAllByRole('link')
    expect(entries).toHaveLength(10)
    entries.forEach((entry, index) => {
      expect(entry.textContent).toMatch(new RegExp(`^${index + 1}\\. \\S`))
    })
    // The number in the title is the only one: the list draws no marker.
    expect(list).toHaveStyle({ listStyleType: 'none' })
  })
})
