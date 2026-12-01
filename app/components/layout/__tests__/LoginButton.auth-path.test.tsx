import { render, screen } from '@testing-library/react'

let mockPathname = '/'
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }))
jest.mock('../../Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}))
jest.mock('@/lib/hooks/useLoginModal', () => ({
  useLoginModal: () => ({ openLoginModal: jest.fn() }),
}))

import LoginButton, { isAuthPath } from '../LoginButton'

describe('LoginButton on auth pages', () => {
  it('classifies auth paths', () => {
    expect(isAuthPath('/login')).toBe(true)
    expect(isAuthPath('/auth/callback')).toBe(true)
    expect(isAuthPath('/reset-password')).toBe(true)
    expect(isAuthPath('/loginx')).toBe(false)
    expect(isAuthPath('/')).toBe(false)
  })

  it('hides the redundant top-right login button on /login', () => {
    mockPathname = '/login'
    const { container } = render(<LoginButton />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the button elsewhere', () => {
    mockPathname = '/rankings'
    render(<LoginButton />)
    expect(screen.getByRole('button', { name: 'login' })).toBeInTheDocument()
  })
})
