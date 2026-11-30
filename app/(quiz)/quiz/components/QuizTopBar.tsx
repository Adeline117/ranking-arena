'use client'

import Link from 'next/link'
import { useQuizT } from '../useQuizT'
import './quiz-topbar.css'

/**
 * Minimal global navigation for the Provider-less quiz shell: the full TopNav
 * needs auth/query Providers this route deliberately skips, but the page must
 * never be a dead end — always offer a way back to Arena.
 */
export default function QuizTopBar() {
  const { t } = useQuizT()
  return (
    <nav className="quiz-topbar" aria-label={t('quizNavLabel')}>
      <Link href="/" className="quiz-topbar-brand">
        Arena
      </Link>
      <div className="quiz-topbar-links">
        <Link href="/" className="quiz-topbar-link">
          {t('quizNavRankings')}
        </Link>
        <Link href="/learn" className="quiz-topbar-link">
          {t('quizNavLearn')}
        </Link>
      </div>
    </nav>
  )
}
