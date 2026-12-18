/**
 * The exchange page says which part of a board is ranked when the source
 * publishes only part of it (#715: bitget_futures, only traders whose ROI is
 * not zero). Other sources show no such note.
 */
import React from 'react'

const mockFrom = jest.fn()

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: mockFrom }),
}))

jest.mock('next/navigation', () => ({
  notFound: jest.fn(),
  redirect: jest.fn(),
}))

jest.mock('@/lib/i18n/server', () => ({
  getServerTranslation: async () => ({
    t: (key: string) =>
      (
        ({
          dataUnknown: 'Unknown',
          exchangePageSubtitle: '{count} ranked traders on {name} ({type}).',
          sourceScopeNonZeroRoi: 'Only {name} traders with a non-zero ROI.',
        }) as Record<string, string>
      )[key] ?? key,
  }),
}))

jest.mock('@/app/components/ui/PageHeader', () => ({
  __esModule: true,
  default: 'page-header',
}))

jest.mock('@/app/components/ui/Breadcrumb', () => ({
  __esModule: true,
  default: 'breadcrumb-trail',
}))

function makeQuery(result: { data?: unknown[] | null; error: unknown; count?: number | null }) {
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'then') {
          return (resolve: (value: typeof result) => unknown) =>
            Promise.resolve(result).then(resolve)
        }
        return jest.fn(() => proxy)
      },
    }
  )
  return proxy
}

function rankedRow(source: string) {
  return {
    source,
    source_trader_id: 'trader-id',
    handle: 'Trader',
    arena_score: 99,
    roi: 30,
    pnl: 1000,
    win_rate: 60,
    max_drawdown: 20,
    rank: 1,
    score_completeness: 'full',
    metrics_estimated: false,
    is_outlier: false,
    computed_at: new Date().toISOString(),
    season_id: '90D',
  }
}

function findByType(node: React.ReactNode, type: string): React.ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByType(child, type)
      if (found) return found
    }
    return null
  }
  if (!React.isValidElement(node)) return null
  if (node.type === type) return node
  return findByType((node.props as { children?: React.ReactNode }).children, type)
}

function findByTestId(node: React.ReactNode, testId: string): React.ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId)
      if (found) return found
    }
    return null
  }
  if (!React.isValidElement(node)) return null
  const props = node.props as { 'data-testid'?: string; children?: React.ReactNode }
  if (props['data-testid'] === testId) return node
  return findByTestId(props.children, testId)
}

import { sourcePopulationScopeKey } from '@/lib/constants/source-scope'
import ExchangeLandingPage from '../page'

describe('exchange page population scope', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('names bitget_futures as the only partial board', () => {
    expect(sourcePopulationScopeKey('bitget_futures')).toBe('sourceScopeNonZeroRoi')
    expect(sourcePopulationScopeKey('bitget_cfd')).toBeNull()
    expect(sourcePopulationScopeKey('bitget_spot')).toBeNull()
    expect(sourcePopulationScopeKey('binance_futures')).toBeNull()
    expect(sourcePopulationScopeKey('toString')).toBeNull()
  })

  it('says bitget_futures ranks only traders with a non-zero ROI', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [rankedRow('bitget_futures')], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 950, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'bitget' }) })
    const note = findByTestId(page, 'exchange-population-scope')

    expect(note).not.toBeNull()
    expect((note!.props as { children: string }).children).toMatch(
      /^Only .*Bitget.* traders with a non-zero ROI\.$/
    )
  })

  it('shows no scope note for a whole board', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [rankedRow('binance_futures')], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })

    expect(findByTestId(page, 'exchange-population-scope')).toBeNull()
  })

  it('shows a breadcrumb back to the leaderboard ending on the exchange (#1585)', async () => {
    mockFrom
      .mockReturnValueOnce(makeQuery({ data: [rankedRow('binance_futures')], error: null }))
      .mockReturnValueOnce(makeQuery({ count: 42, error: null }))

    const page = await ExchangeLandingPage({ params: Promise.resolve({ slug: 'binance' }) })
    const trail = findByType(page, 'breadcrumb-trail')

    expect(trail).not.toBeNull()
    const items = (trail!.props as { items: { label: string; href?: string }[] }).items
    expect(items[0]).toEqual({ label: 'leaderboardBreadcrumb', href: '/' })
    expect(items.at(-1)?.label).toMatch(/Binance/)
  })
})
