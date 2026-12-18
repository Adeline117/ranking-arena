/**
 * Component-level test of the Stats tab decision on the trader page.
 *
 * TraderProfileClient itself is not rendered (about 1,800 lines and dozens of
 * data hooks). The harness below wires the same real pieces in the same way
 * TraderProfileClient does: useTraderTabs (URL-driven active tab),
 * useStatsTabVisibility (the decision, on real React Query and the real
 * records hooks), TraderTabs (`hideTabs`), SwipeableView (`swipeTabKeys`
 * indexes, Stats pane left out when hidden) and ServingRecordsSection as the
 * Stats pane content. Only the network (`fetcher`) and Next's URL are mocked.
 */
import React from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { fetcher } from '@/lib/hooks/fetchers'
import TraderTabs from '@/app/components/trader/TraderTabs'
import SwipeableView from '@/app/components/ui/SwipeableView'
import ServingRecordsSection from '@/app/components/trader/serving/ServingRecordsSection'
import type { SourceCapability } from '@/lib/data/serving/types'
import { useTraderTabs } from '../hooks/useTraderTabs'
import { useStatsTabVisibility } from '../hooks/useStatsTabAvailability'
import { STATS_TAB_EXCLUDED_RECORD_KINDS } from '../stats-tab-visibility'
import {
  capabilityWith,
  copierAggregate,
  deferred,
  kindOf,
  queryWrapper,
  recordsPage,
} from '../testing/stats-tab-fixtures'

const mockUrl = { search: '', listeners: new Set<() => void>() }
function mockSetSearch(search: string) {
  mockUrl.search = search
  mockUrl.listeners.forEach((listener) => listener())
}

jest.mock('next/navigation', () => ({
  usePathname: () => '/trader/alice',
  useSearchParams: () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useSyncExternalStore } = require('react') as typeof import('react')
    const search = useSyncExternalStore(
      (listener: () => void) => {
        mockUrl.listeners.add(listener)
        return () => mockUrl.listeners.delete(listener)
      },
      () => mockUrl.search
    )
    return new URLSearchParams(search)
  },
}))
jest.mock('../hooks/replaceUrlShallow', () => ({
  replaceUrlShallow: (url: string) => mockSetSearch(url.split('?')[1] ?? ''),
}))
jest.mock('@/lib/hooks/fetchers', () => ({ fetcher: jest.fn() }))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key, language: 'en' }),
}))
jest.mock('@/app/components/common/RecordProvenanceFooter', () => () => null)

const mockFetcher = fetcher as jest.Mock
const ALL = capabilityWith(['position_history', 'orders', 'transfers', 'copiers'])

function Harness({ capability }: { capability: SourceCapability | null }) {
  const { tabKeys, activeTab, visitedTabs, handleTabChange } = useTraderTabs(null)
  const { statsTabHidden, swipeTabKeys } = useStatsTabVisibility({
    source: 'okx',
    exchangeTraderId: 't1',
    capability,
    enabled: true,
    tabKeys,
    activeTab,
    handleTabChange,
  })
  return (
    <>
      <TraderTabs
        activeTab={activeTab}
        onTabChange={handleTabChange}
        hideTabs={statsTabHidden ? ['stats'] : undefined}
      />
      <div data-testid="swipe">
        <SwipeableView
          activeIndex={Math.max(0, swipeTabKeys.indexOf(activeTab))}
          onIndexChange={(i) => {
            const nextTab = swipeTabKeys[i]
            if (!nextTab) return
            handleTabChange(nextTab)
          }}
        >
          <div id="panel-overview" />
          {!statsTabHidden && (
            <div id="panel-stats">
              {visitedTabs.has('stats') ? (
                <ServingRecordsSection
                  source="okx"
                  exchangeTraderId="t1"
                  capability={capability}
                  tf={90}
                  excludeKinds={STATS_TAB_EXCLUDED_RECORD_KINDS}
                />
              ) : null}
            </div>
          )}
          <div id="panel-portfolio" />
          {false}
        </SwipeableView>
      </div>
    </>
  )
}

function renderPage(capability: SourceCapability | null = ALL) {
  return render(<Harness capability={capability} />, { wrapper: queryWrapper() })
}

const tab = (key: string) => screen.queryByRole('tab', { name: key })
const selectedTab = () =>
  within(screen.getByRole('tablist', { name: 'traderProfileTabs' }))
    .getAllByRole('tab')
    .find((el) => el.getAttribute('aria-selected') === 'true')
    ?.getAttribute('id')
const paneIds = () =>
  Array.from(screen.getByTestId('swipe').querySelectorAll('[id^="panel-"]')).map((el) => el.id)
const requestsFor = (kind: string) =>
  mockFetcher.mock.calls.filter(([url]) => kindOf(url as string) === kind).length

function answerAll(byKind: Partial<Record<string, unknown>> = {}) {
  mockFetcher.mockImplementation((url: string) => {
    const kind = kindOf(url)
    if (kind in byKind) return byKind[kind]
    return Promise.resolve(kind === 'copiers' ? copierAggregate(0) : recordsPage([]))
  })
}

function swipe(deltaX: number) {
  const track = screen.getByTestId('swipe').firstElementChild!.firstElementChild!
  const at = (x: number) => ({ touches: [{ clientX: x, clientY: 0 }] })
  fireEvent.touchStart(track, at(200))
  fireEvent.touchMove(track, at(200 + deltaX / 2)) // locks the direction
  fireEvent.touchMove(track, at(200 + deltaX))
  fireEvent.touchEnd(track)
}

describe('Stats tab visibility on the trader page', () => {
  beforeAll(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    Element.prototype.scrollIntoView = jest.fn()
  })

  beforeEach(() => {
    mockFetcher.mockReset()
    mockUrl.search = ''
  })

  it('(a) has no Stats tab when every supported kind returns nothing for this trader', async () => {
    answerAll()
    renderPage()

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    await act(async () => {})
    expect(tab('stats')).toBeNull()
    expect(tab('overview')).not.toBeNull()
    expect(tab('portfolio')).not.toBeNull()
    expect(paneIds()).toEqual(['panel-overview', 'panel-portfolio'])
  })

  it('(b) offers the Stats tab once any kind has rows, and the tab reuses that request', async () => {
    const orders = deferred()
    answerAll({ orders: orders.promise })
    renderPage()

    // Not offered while the answer is unknown: it may only appear late.
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    await act(async () => {})
    expect(tab('stats')).toBeNull()

    await act(async () => orders.resolve(recordsPage([{ symbol: 'BTCUSDT', side: 'buy' }])))
    await waitFor(() => expect(tab('stats')).not.toBeNull())
    expect(paneIds()).toEqual(['panel-overview', 'panel-stats', 'panel-portfolio'])

    fireEvent.click(tab('stats')!)
    expect(selectedTab()).toBe('tab-stats')
    expect(mockUrl.search).toBe('tab=stats')
    expect(await screen.findByText('BTCUSDT')).toBeInTheDocument()
    // The tab content read the cached page: still one orders request.
    expect(requestsFor('orders')).toBe(1)
  })

  it('(c) keeps a ?tab=stats link while loading, then returns to Overview once empty is confirmed', async () => {
    const orders = deferred()
    answerAll({ orders: orders.promise })
    mockUrl.search = 'tab=stats&period=30D'
    renderPage()

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    await act(async () => {})
    expect(selectedTab()).toBe('tab-stats')
    expect(tab('stats')).not.toBeNull()
    expect(mockUrl.search).toBe('tab=stats&period=30D')

    await act(async () => orders.resolve(recordsPage([])))
    await waitFor(() => expect(selectedTab()).toBe('tab-overview'))
    expect(tab('stats')).toBeNull()
    // Only the tab parameter is dropped.
    expect(mockUrl.search).toBe('period=30D')
  })

  it('(c) keeps a ?tab=stats link when the data that arrives has rows', async () => {
    const orders = deferred()
    answerAll({ orders: orders.promise })
    mockUrl.search = 'tab=stats'
    renderPage()

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    expect(selectedTab()).toBe('tab-stats')

    await act(async () => orders.resolve(recordsPage([{ symbol: 'ETHUSDT' }])))
    expect(await screen.findByText('ETHUSDT')).toBeInTheDocument()
    expect(selectedTab()).toBe('tab-stats')
    expect(mockUrl.search).toBe('tab=stats')
  })

  it('(c) does not withdraw a Stats tab that was open while loading when the visitor switches away', async () => {
    const orders = deferred()
    answerAll({ orders: orders.promise })
    mockUrl.search = 'tab=stats'
    renderPage()
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))

    fireEvent.click(tab('overview')!)
    expect(selectedTab()).toBe('tab-overview')
    expect(tab('stats')).not.toBeNull()

    await act(async () => orders.resolve(recordsPage([{ symbol: 'ETHUSDT' }])))
    await act(async () => {})
    expect(tab('stats')).not.toBeNull()
  })

  it('(d) keeps the Stats tab, with its retry panel, when a request fails', async () => {
    mockFetcher.mockImplementation((url: string) =>
      kindOf(url) === 'orders'
        ? Promise.reject(new Error('HTTP 500'))
        : Promise.resolve(kindOf(url) === 'copiers' ? copierAggregate(0) : recordsPage([]))
    )
    mockUrl.search = 'tab=stats'
    renderPage()

    // The records hook retries twice before reporting the failure.
    await waitFor(() => expect(requestsFor('orders')).toBe(3))
    expect(await screen.findByText('moduleRetry')).toBeInTheDocument()
    expect(selectedTab()).toBe('tab-stats')
    expect(tab('stats')).not.toBeNull()
    expect(mockUrl.search).toBe('tab=stats')
  })

  it('(d) offers the Stats tab after a failed request also when it was not open', async () => {
    mockFetcher.mockImplementation((url: string) =>
      kindOf(url) === 'transfers'
        ? Promise.reject(new Error('HTTP 500'))
        : Promise.resolve(kindOf(url) === 'copiers' ? copierAggregate(0) : recordsPage([]))
    )
    renderPage()
    await waitFor(() => expect(tab('stats')).not.toBeNull())
    expect(selectedTab()).toBe('tab-overview')
  })

  it('(e) swipes straight from Overview to Portfolio and back while the Stats tab is hidden', async () => {
    answerAll()
    renderPage()
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(4))
    await act(async () => {})
    expect(paneIds()).toEqual(['panel-overview', 'panel-portfolio'])

    swipe(-120)
    expect(selectedTab()).toBe('tab-portfolio')
    expect(mockUrl.search).toBe('tab=portfolio')

    swipe(120)
    expect(selectedTab()).toBe('tab-overview')
    expect(mockUrl.search).toBe('')
  })

  it('(e) swipes through Stats when the trader has data', async () => {
    answerAll({ transfers: Promise.resolve(recordsPage([{ direction: 'in', amount: '5' }])) })
    renderPage()
    await waitFor(() => expect(tab('stats')).not.toBeNull())

    swipe(-120)
    expect(selectedTab()).toBe('tab-stats')
    swipe(-120)
    expect(selectedTab()).toBe('tab-portfolio')
  })

  it('has no Stats tab and asks nothing when the source supports no Stats kind', async () => {
    renderPage(capabilityWith(['positions']))
    await act(async () => {})
    expect(tab('stats')).toBeNull()
    expect(mockFetcher).not.toHaveBeenCalled()
  })

  it('does not bounce a ?tab=stats link while the capability is not known', async () => {
    mockUrl.search = 'tab=stats'
    renderPage(null)
    await act(async () => {})
    expect(selectedTab()).toBe('tab-stats')
    expect(mockUrl.search).toBe('tab=stats')
  })
})
