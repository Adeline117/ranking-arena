import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { OverviewTabProps } from '../tabs/OverviewTab'

// These cases cover the verification marker itself, which is switched off for
// the first public launch (history-verification-publication.ts). They run with
// it on; the off state has its own test file.
jest.mock('@/app/components/trader/history-verification-publication', () => ({
  HISTORY_VERIFICATION_NOTICE_PUBLISHED: true,
}))

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function DynamicModule({ layout }: { layout?: string }) {
      return <div data-testid="dynamic-module" data-layout={layout} />
    },
}))
jest.mock('@/app/components/trader/serving/RecentActivityCard', () => ({
  __esModule: true,
  default: ({ enabled, onViewAll }: { enabled: boolean; onViewAll?: () => void }) => (
    <button data-testid="recent-trades" data-enabled={String(enabled)} onClick={onViewAll} />
  ),
}))
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
// Claim is on by default here so the #847 prompt cases keep their meaning; the
// launch-scope case below turns it off.
const mockFeatures = { social: false, claim: true }
jest.mock('@/lib/features', () => ({
  get features() {
    return mockFeatures
  },
}))
jest.mock('@/app/components/utils/ErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/trader/OverviewPerformanceCard', () => ({
  __esModule: true,
  default: () => <div data-testid="primary-performance" />,
}))
jest.mock('@/app/components/base', () => ({
  Box: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  Text: ({ children, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
    <span {...props}>{children}</span>
  ),
}))

import { OverviewTab } from '../tabs/OverviewTab'

const linkedAccounts: OverviewTabProps['linkedAccounts'] = [
  {
    id: 'bybit:primary',
    platform: 'bybit',
    traderKey: 'primary',
    handle: 'Primary',
    label: null,
    isPrimary: true,
    roi: 10,
    pnl: null,
    arenaScore: null,
    winRate: 55,
    maxDrawdown: 10,
    rank: null,
  },
  {
    id: 'okx:secondary',
    platform: 'okx',
    traderKey: 'secondary',
    handle: 'Secondary',
    label: null,
    isPrimary: false,
    roi: 20,
    pnl: null,
    arenaScore: null,
    winRate: 60,
    maxDrawdown: 8,
    rank: null,
  },
]

const baseProps: OverviewTabProps = {
  data: {
    handle: 'Primary',
    source: 'bybit',
    source_trader_id: 'primary',
    roi: 99,
    pnl: 999,
    arena_score: 88,
  },
  traderProfile: { id: 'primary', handle: 'Primary', source: 'bybit' },
  traderPerformance: { roi_90d: 99, pnl: 999, arena_score: 88 },
  traderSimilar: [],
  hasMultipleAccounts: true,
  activeAccount: 'all',
  aggregatedData: { combinedPnl: null, bestRoi: null, weightedScore: null },
  linkedAccounts,
  suppressAccountContent: true,
  accountContentStatus: 'unavailable',
  currentUserId: null,
  isVerifiedClaimOwner: false,
  isVerifiedTrader: false,
  verifiedTraderProfile: null,
  claimedUser: null,
}

describe('OverviewTab account scope', () => {
  it('shows linked evidence but never primary performance or charts in All accounts scope', () => {
    render(<OverviewTab {...baseProps} />)

    expect(screen.queryByTestId('primary-performance')).not.toBeInTheDocument()
    expect(screen.queryByText('traderAccountDataUnavailable')).not.toBeInTheDocument()
    expect(screen.getByTestId('dynamic-module')).toBeInTheDocument()
  })

  it('shows a neutral checking state and no account module while selection is unresolved', () => {
    render(
      <OverviewTab
        {...baseProps}
        hasMultipleAccounts={false}
        activeAccount="okx:secondary"
        aggregatedData={null}
        accountContentStatus="checking"
      />
    )

    expect(screen.getByRole('status')).toHaveTextContent('traderAccountDataChecking')
    expect(screen.queryByTestId('primary-performance')).not.toBeInTheDocument()
    expect(screen.queryByTestId('dynamic-module')).not.toBeInTheDocument()
  })

  it('renders account modules only after the caller marks the exact detail safe', () => {
    render(
      <OverviewTab
        {...baseProps}
        hasMultipleAccounts={false}
        activeAccount="okx:secondary"
        aggregatedData={null}
        suppressAccountContent={false}
      />
    )

    expect(screen.getByTestId('primary-performance')).toBeInTheDocument()
  })

  it('replaces the performance card and history charts with the verification placeholder', () => {
    render(
      <OverviewTab
        {...baseProps}
        hasMultipleAccounts={false}
        activeAccount="bybit:primary"
        aggregatedData={null}
        suppressAccountContent={false}
        historyUnderVerification
      />
    )

    expect(screen.queryByTestId('primary-performance')).not.toBeInTheDocument()
    expect(screen.getByText('historyVerificationTitle')).toBeInTheDocument()
    // #825: rank and ROI live in the header and metric cards, not repeated here.
    expect(screen.getByTestId('history-verification-notice').textContent).toBe(
      'historyVerificationTitle'
    )
  })

  // #874: beside a lone notice the similar-trader sidebar left the main column
  // blank. Without charts the tab is one column that opens with recent trades.
  it('fills the main column with recent trades and similar traders when history is quarantined', () => {
    const onTabChange = jest.fn()
    render(
      <OverviewTab
        {...baseProps}
        hasMultipleAccounts={false}
        activeAccount="bybit:primary"
        aggregatedData={null}
        suppressAccountContent={false}
        historyUnderVerification
        recentTradesEnabled
        onTabChange={onTabChange}
        traderSimilar={[{ id: 'peer', handle: 'Peer', source: 'bybit' }]}
      />
    )

    const main = within(screen.getByTestId('overview-main-column'))
    expect(main.getByTestId('recent-trades')).toHaveAttribute('data-enabled', 'true')
    expect(main.getByTestId('history-verification-notice')).toBeInTheDocument()
    // Every similar-trader module on the page sits in the main column, as a grid.
    const grids = screen
      .getAllByTestId('dynamic-module')
      .filter((node) => node.getAttribute('data-layout') === 'grid')
    expect(grids).toHaveLength(1)
    expect(screen.getByTestId('overview-main-column')).toContainElement(grids[0])
    expect(screen.getByTestId('overview-main-column').parentElement?.children).toHaveLength(1)

    fireEvent.click(main.getByTestId('recent-trades'))
    expect(onTabChange).toHaveBeenCalledWith('stats')
  })

  it('keeps similar traders in the sidebar when history is not under verification', () => {
    render(
      <OverviewTab
        {...baseProps}
        hasMultipleAccounts={false}
        activeAccount="bybit:primary"
        aggregatedData={null}
        suppressAccountContent={false}
        traderSimilar={[{ id: 'peer', handle: 'Peer', source: 'bybit' }]}
      />
    )

    const mainColumn = screen.getByTestId('overview-main-column')
    expect(mainColumn.parentElement?.children).toHaveLength(2)
    expect(screen.queryByTestId('recent-trades')).not.toBeInTheDocument()
    expect(screen.queryByTestId('history-verification-notice')).not.toBeInTheDocument()
  })

  describe('claim prompt (#847)', () => {
    const accountProps = {
      ...baseProps,
      hasMultipleAccounts: false,
      aggregatedData: null,
      suppressAccountContent: false,
    }

    it('is hidden for a source Arena cannot verify', () => {
      render(<OverviewTab {...accountProps} activeAccount="bybit:primary" />)

      expect(screen.queryByText('claimYourProfileShort')).not.toBeInTheDocument()
      expect(screen.queryByText('loginToClaim')).not.toBeInTheDocument()
    })

    it('stays for a wallet source that can be claimed by signature', () => {
      render(
        <OverviewTab
          {...accountProps}
          activeAccount="hyperliquid:0xabc"
          data={{ ...baseProps.data, source: 'hyperliquid', source_trader_id: '0xabc' }}
          traderProfile={{ id: '0xabc', handle: '0xabc', source: 'hyperliquid' }}
        />
      )

      expect(screen.getByText('claimYourProfileShort')).toBeInTheDocument()
      const claim = screen.getByText('loginToClaim')
      // #1652: white text on the deep brand shade clears AA in both themes.
      expect(claim.style.background).toBe('var(--color-brand-deep)')
    })

    it('is hidden for a claimable wallet source while the claim flag is off (#1594)', () => {
      mockFeatures.claim = false
      try {
        render(
          <OverviewTab
            {...accountProps}
            activeAccount="hyperliquid:0xabc"
            data={{ ...baseProps.data, source: 'hyperliquid', source_trader_id: '0xabc' }}
            traderProfile={{ id: '0xabc', handle: '0xabc', source: 'hyperliquid' }}
          />
        )

        expect(screen.queryByText('claimYourProfileShort')).not.toBeInTheDocument()
        expect(screen.queryByText('loginToClaim')).not.toBeInTheDocument()
      } finally {
        mockFeatures.claim = true
      }
    })
  })
})
