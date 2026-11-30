import { render, screen, waitFor } from '@testing-library/react'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))

import QuizTopBar from '../QuizTopBar'
import QuizText from '../QuizText'
import QuizStartButton from '../QuizStartButton'

describe('quiz start page i18n + nav', () => {
  afterEach(() => window.localStorage.clear())

  it('renders English by default with a way back to Arena', () => {
    render(
      <>
        <QuizTopBar />
        <h1>
          <QuizText k="quizTitle" />
        </h1>
      </>
    )
    expect(screen.getByRole('heading', { name: 'Trading Personality Test' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Arena' })).toHaveAttribute('href', '/')
    expect(screen.getByRole('link', { name: 'Learn' })).toHaveAttribute('href', '/learn')
  })

  it('adopts the site-wide zh language for title, nav and CTA', async () => {
    window.localStorage.setItem('language', 'zh')
    render(
      <>
        <QuizTopBar />
        <h1>
          <QuizText k="quizTitle" />
        </h1>
        <QuizStartButton />
      </>
    )
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: '交易人格测试' })).toBeInTheDocument()
    )
    expect(screen.getByRole('link', { name: '排行榜' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /开始测试/ })).toBeInTheDocument()
  })
})
