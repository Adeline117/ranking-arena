import React from 'react'
import { render, screen } from '@testing-library/react'
import MobileProfileMenu from '../MobileProfileMenu'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'zh' }),
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
  },
}))

describe('MobileProfileMenu', () => {
  it('offers settings but no Pro upgrade entry while the site is free (#870)', async () => {
    render(<MobileProfileMenu />)

    expect(await screen.findByRole('link', { name: 'settings' })).toHaveAttribute(
      'href',
      '/settings'
    )
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).not.toContain('/pricing')
    expect(screen.queryByText('upgradeToPro')).not.toBeInTheDocument()
  })
})
