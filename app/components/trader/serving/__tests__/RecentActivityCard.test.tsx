import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { RecentActivityCard } from '../RecentActivityCard'
import { useTraderRecords } from '@/lib/hooks/useTraderRecords'
import { t as i18nT } from '@/lib/i18n'

jest.mock('@/lib/hooks/useTraderRecords', () => ({ useTraderRecords: jest.fn() }))
jest.mock('@/lib/i18n', () => ({
  t: jest.fn((key: string) => key),
  getLanguage: () => 'en',
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/ui/Metric', () => () => null)

const props = {
  source: 'gmx',
  exchangeTraderId: 'trader-a',
  enabled: true,
}

function recordsResult(completeness: unknown) {
  return {
    rows: [{ symbol: 'BTC', side: 'buy' }],
    completeness,
  }
}

describe('RecentActivityCard history completeness', () => {
  beforeEach(() => jest.clearAllMocks())

  it('fails closed for legacy order data without completeness metadata', () => {
    ;(useTraderRecords as jest.Mock).mockReturnValue(recordsResult(null))

    render(<RecentActivityCard {...props} />)

    expect(screen.getByRole('status', { name: 'historyCompletenessUnknownTitle' })).toHaveAttribute(
      'data-history-completeness',
      'unknown'
    )
  })

  it('renders partial history and suppresses the notice only for complete history', () => {
    ;(useTraderRecords as jest.Mock).mockReturnValue(
      recordsResult({ state: 'partial', reason: 'interactive_preview' })
    )
    const view = render(<RecentActivityCard {...props} />)
    expect(screen.getByRole('status', { name: 'historyCompletenessPartialTitle' })).toHaveAttribute(
      'data-history-completeness',
      'partial'
    )
    ;(useTraderRecords as jest.Mock).mockReturnValue(
      recordsResult({
        state: 'complete',
        reason: 'verified_terminal_history',
        evidenceState: 'verified',
        scanTerminalState: 'exhausted',
        blockerReasons: [],
      })
    )
    view.unmount()
    render(<RecentActivityCard {...props} />)

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

describe('RecentActivityCard view-all control (#825)', () => {
  it('opens the Stats tab from a real button, and shows no dead hint without one', () => {
    ;(useTraderRecords as jest.Mock).mockReturnValue(recordsResult(null))
    const onViewAll = jest.fn()
    const view = render(<RecentActivityCard {...props} onViewAll={onViewAll} />)

    fireEvent.click(screen.getByRole('button', { name: 'recentActivityViewAll' }))
    expect(onViewAll).toHaveBeenCalledTimes(1)

    view.unmount()
    render(<RecentActivityCard {...props} />)
    expect(screen.queryByText('recentActivityViewAll')).not.toBeInTheDocument()
  })
})

describe('RecentActivityCard trade side wording (#1155)', () => {
  // A label that differs from both the key and the recorded value, so a side
  // printed raw (or a key printed untranslated) cannot pass.
  beforeEach(() => {
    jest.clearAllMocks()
    ;(i18nT as jest.Mock).mockImplementation((key: string) => `translated:${key}`)
  })
  afterEach(() => {
    ;(i18nT as jest.Mock).mockImplementation((key: string) => key)
  })

  it('shows the translated side for long, short, buy and sell in any letter case', () => {
    ;(useTraderRecords as jest.Mock).mockReturnValue({
      rows: [
        { symbol: 'A', side: 'SHORT', ts: '2026-12-13T00:00:00Z' },
        { symbol: 'B', side: 'Long', ts: '2026-12-13T00:01:00Z' },
        { symbol: 'C', side: 'buy', ts: '2026-12-13T00:02:00Z' },
        { symbol: 'D', side: 'SELL', ts: '2026-12-13T00:03:00Z' },
      ],
      completeness: { state: 'complete', reason: 'bound' },
    })

    const { container } = render(<RecentActivityCard {...props} />)

    for (const key of ['short', 'long', 'tradeBuy', 'tradeSell']) {
      expect(screen.getByText(`translated:${key}`)).toBeInTheDocument()
    }
    for (const raw of ['SHORT', 'Long', 'buy', 'SELL']) {
      expect(screen.queryByText(raw)).toBeNull()
    }
    expect(container).not.toHaveTextContent('SHORT')
  })

  it('shows an unrecognised side as recorded and a missing one as a dash', () => {
    ;(useTraderRecords as jest.Mock).mockReturnValue({
      rows: [
        { symbol: 'A', side: 'close_long', ts: '2026-12-13T00:00:00Z' },
        { symbol: 'B', ts: '2026-12-13T00:01:00Z' },
      ],
      completeness: { state: 'complete', reason: 'bound' },
    })

    render(<RecentActivityCard {...props} />)

    expect(screen.getByText('close_long')).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
  })
})
