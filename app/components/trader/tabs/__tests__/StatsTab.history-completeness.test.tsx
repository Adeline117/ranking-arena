import { render, screen } from '@testing-library/react'
import StatsTab from '../StatsTab'

const mockStatsPage = jest.fn((_props: Record<string, unknown>) => <div data-testid="stats-page" />)

// These cases cover the verification marker itself, which is switched off for
// the first public launch (history-verification-publication.ts). They run with
// it on; the off state has its own test file.
jest.mock('@/app/components/trader/history-verification-publication', () => ({
  HISTORY_VERIFICATION_NOTICE_PUBLISHED: true,
}))

jest.mock('next/dynamic', () => () => (props: Record<string, unknown>) => mockStatsPage(props))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))

const baseProps = {
  visited: true,
  positionHistory: [],
  isPro: true,
  onUnlock: jest.fn(),
}

describe('StatsTab history completeness', () => {
  beforeEach(() => jest.clearAllMocks())

  it('renders the history disclosure path even when every data array is empty', () => {
    const completeness = {
      state: 'unknown' as const,
      reason: 'history_evidence_not_bound' as const,
    }
    render(<StatsTab {...baseProps} historyCompleteness={completeness} />)

    expect(screen.getByTestId('stats-page')).toBeInTheDocument()
    expect(mockStatsPage).toHaveBeenCalledWith(
      expect.objectContaining({ historyCompleteness: completeness })
    )
  })

  it('keeps the legacy empty state when no serving history evidence exists', () => {
    render(<StatsTab {...baseProps} historyCompleteness={null} />)

    expect(screen.queryByTestId('stats-page')).not.toBeInTheDocument()
    expect(screen.getByText('noStatsData')).toBeInTheDocument()
  })

  it('shows only the verification placeholder when quarantined history has no records', () => {
    render(<StatsTab {...baseProps} historyCompleteness={null} historyUnderVerification />)

    expect(screen.getByText('historyVerificationTitle')).toBeInTheDocument()
    expect(screen.queryByTestId('stats-page')).not.toBeInTheDocument()
  })
})
