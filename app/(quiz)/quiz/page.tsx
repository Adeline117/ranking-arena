/**
 * /quiz — Trading Personality Quiz start page
 *
 * Server Component: renders instantly with zero JS.
 * Only the Start button is a client component (tiny, just handles navigation).
 */

import Image from 'next/image'
import QuizStartButton from './components/QuizStartButton'
import QuizText from './components/QuizText'
import './quiz.css'

export default function QuizPage() {
  return (
    <div className="quiz-start-wrapper">
      <div className="quiz-start-card">
        <div className="quiz-start-content">
          {/* Floating ambient orbs */}
          <div className="quiz-start-orbs" aria-hidden="true">
            <div className="quiz-orb quiz-orb-1" />
            <div className="quiz-orb quiz-orb-2" />
            <div className="quiz-orb quiz-orb-3" />
          </div>

          {/* Arena logo */}
          <div className="quiz-start-logo-wrap">
            <div className="quiz-start-logo-pulse" />
            <Image
              className="quiz-start-logo-img"
              src="/logo-symbol.png"
              alt="Arena"
              width={96}
              height={96}
              priority
            />
          </div>

          {/* Title block */}
          <div className="quiz-start-text">
            <h1 className="quiz-start-title">
              <QuizText k="quizTitle" />
            </h1>
            <p className="quiz-start-subtitle">
              <QuizText k="quizSubtitle" />
            </p>
          </div>

          {/* Feature highlights */}
          <div className="quiz-badge-row">
            <span className="quiz-badge">
              <span className="quiz-badge-icon">
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                  <circle cx="9" cy="7" r="4" />
                  <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                  <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              </span>
              <QuizText k="quizBadge12Types" />
            </span>
            <span className="quiz-badge">
              <span className="quiz-badge-icon">
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
              </span>
              <QuizText k="quizBadgeMatchLegend" />
            </span>
            <span className="quiz-badge">
              <span className="quiz-badge-icon">
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
              </span>
              <QuizText k="quizBadge5Min" />
            </span>
          </div>

          {/* CTA — only client component on this page */}
          <QuizStartButton />
        </div>
      </div>
    </div>
  )
}
