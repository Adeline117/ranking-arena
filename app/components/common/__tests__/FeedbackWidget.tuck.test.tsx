import { act, render, screen } from '@testing-library/react'

jest.mock('next/navigation', () => ({ usePathname: () => '/rankings' }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (k: string) => k }),
}))
jest.mock('@/app/components/ui/Toast', () => ({ useToast: () => ({ showToast: jest.fn() }) }))

import FeedbackWidget from '../FeedbackWidget'

function scrollTo(y: number) {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
  act(() => {
    window.dispatchEvent(new Event('scroll'))
  })
}

describe('FeedbackWidget launcher on phones', () => {
  beforeEach(() => {
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    window.matchMedia = jest.fn().mockReturnValue({ matches: true }) as never
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })
  afterEach(() => jest.restoreAllMocks())

  it('tucks away while scrolling down and returns on scroll up', () => {
    render(<FeedbackWidget />)
    const btn = screen.getByRole('button', { name: 'feedbackTitle' })
    expect(btn).not.toHaveClass('feedback-launch-button--tucked')
    scrollTo(400)
    expect(btn).toHaveClass('feedback-launch-button--tucked')
    scrollTo(300)
    expect(btn).not.toHaveClass('feedback-launch-button--tucked')
  })
})
