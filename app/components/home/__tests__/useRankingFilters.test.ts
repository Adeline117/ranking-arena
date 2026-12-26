/**
 * useRankingFilters — 首页排行榜筛选/排序/分页的核心状态机。
 *
 * 保护的契约：
 * - URL / localStorage 状态恢复（刷新页面不丢筛选条件）
 * - 客户端过滤管线（category → exchange → preset → advanced）真实执行
 *   （filterByCategory / PRESETS / getScoreGradeLetter / resolveExchangeSlug 均用真实实现）
 * - 有 fetchPage（服务端分页）时跳过客户端 category/exchange 过滤，避免双重过滤
 * - 免费用户 1000 条上限、Pro 门控埋点、保存筛选器 API 的成功/失败路径
 */

import { renderHook, act } from '@testing-library/react'
import type { Trader } from '../../ranking/RankingTable'
import type { TimeRange } from '../hooks/useTraderData'
import type { FilterConfig } from '../../premium/AdvancedFilter'

// ---------------------------------------------------------------------------
// Mocks — 只 mock 外部依赖（toast/订阅/i18n/auth/埋点），过滤逻辑保持真实
// ---------------------------------------------------------------------------
const mockShowToast = jest.fn()
jest.mock('@/app/components/ui/Toast', () => ({
  __esModule: true,
  useToast: () => ({ showToast: mockShowToast, hideToast: jest.fn() }),
  default: () => null,
}))

// let 变量：单个用例内可切换 Pro 态（免费上限测试需要）
let mockIsPro = true
jest.mock('@/app/components/home/hooks/useSubscription', () => ({
  useSubscription: () => ({
    isPro: mockIsPro,
    isFeaturesUnlocked: mockIsPro,
    isLoading: false,
    tier: mockIsPro ? 'pro' : 'free',
    refresh: jest.fn(),
  }),
}))

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', setLanguage: jest.fn(), t: (key: string) => key }),
  LanguageProvider: ({ children }: { children: unknown }) => children,
}))

// 默认已登录；未登录用例内置为 null
let mockAuthHeaders: Record<string, string> | null = { Authorization: 'Bearer test' }
let mockUserId: string | null = 'user-a'
jest.mock('@/lib/hooks/useAuthSession', () => ({
  useAuthSession: () => ({ getAuthHeaders: () => mockAuthHeaders, userId: mockUserId }),
}))

jest.mock('@/lib/api/client', () => ({ getCsrfHeaders: () => ({}) }))
jest.mock('@/lib/analytics/track', () => ({ trackEvent: jest.fn() }))

import { useRankingFilters } from '../useRankingFilters'
import { trackEvent } from '@/lib/analytics/track'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function trader(id: string, overrides: Partial<Trader> = {}): Trader {
  return {
    id,
    handle: id,
    roi: 10,
    pnl: 500,
    win_rate: 50,
    max_drawdown: 10,
    followers: 0,
    source: 'binance_futures',
    arena_score: 60,
    ...overrides,
  }
}

// 覆盖三个分类：futures / spot / web3（PLATFORM_CATEGORY 真实映射）
const FIXTURES: Trader[] = [
  trader('fut-1', { source: 'binance_futures', roi: 200, pnl: 20000, arena_score: 95 }),
  trader('fut-2', { source: 'bybit', roi: 50, pnl: 100, arena_score: 60 }),
  trader('spot-1', { source: 'binance_spot', roi: 5, pnl: 300, arena_score: 40 }),
  trader('web3-1', { source: 'hyperliquid', roi: 80, pnl: 8000, arena_score: 70 }),
]

const mockFetch = jest.fn()
const mockFetchPage = jest.fn().mockResolvedValue(true)

type HookOptions = {
  traders: Trader[]
  activeTimeRange: TimeRange
  fetchPage?: typeof mockFetchPage
  initialPageIndex?: number
  requiresInitialCohortFetch?: boolean
  initialCohortAttempt?: number
  onInitialCohortSettled?: (succeeded: boolean) => void
}

function setup(traders: Trader[] = FIXTURES, extra: Partial<HookOptions> = {}) {
  return renderHook((props: HookOptions) => useRankingFilters(props), {
    initialProps: { traders, activeTimeRange: '90D' as TimeRange, ...extra },
  })
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  mockFetchPage.mockResolvedValue(true)
  mockIsPro = true
  mockAuthHeaders = { Authorization: 'Bearer test' }
  mockUserId = 'user-a'
  global.fetch = mockFetch as never
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) })
  // jsdom 的真实 localStorage（jest.setup 的 global mock 覆盖不了 window 上的 accessor）
  window.localStorage.clear()
  // 每个用例从干净 URL 出发 — mount effect 会读 window.location.search
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  act(() => {
    jest.runOnlyPendingTimers()
  })
  jest.useRealTimers()
})

// ---------------------------------------------------------------------------
describe('初始状态与默认值', () => {
  it('默认：all 分类 / score desc / 第 1 页 / 无激活筛选，全量透传', () => {
    const { result } = setup()
    expect(result.current.category).toBe('all')
    expect(result.current.sortColumn).toBe('score')
    expect(result.current.sortDir).toBe('desc')
    expect(result.current.currentPage).toBe(1)
    expect(result.current.searchQuery).toBe('')
    expect(result.current.hasActiveFilters).toBe(false)
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
  })

  it('source 取第一个 trader 的来源，空列表回退 all（表头展示依赖它）', () => {
    const { result } = setup()
    expect(result.current.source).toBe('binance_futures')
    const empty = setup([])
    expect(empty.result.current.source).toBe('all')
  })
})

// ---------------------------------------------------------------------------
describe('URL / localStorage 状态恢复', () => {
  it('?roi_min/min_score 恢复 filterConfig 并展开面板（分享链接可复现筛选）', () => {
    window.history.replaceState(null, '', '/?roi_min=60&min_score=65')
    const { result } = setup()
    expect(result.current.filterConfig).toEqual({ roi_min: 60, min_score: 65 })
    expect(result.current.showAdvancedFilter).toBe(true)
    expect(result.current.hasActiveFilters).toBe(true)
    // roi>=60 且 score>=65：只剩 fut-1(200/95) 和 web3-1(80/70)
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1', 'web3-1'])
  })

  it('?sort/order/page/q 恢复排序/分页/搜索状态', () => {
    window.history.replaceState(null, '', '/?sort=roi&order=asc&page=3&q=alice')
    const { result } = setup()
    expect(result.current.sortColumn).toBe('roi')
    expect(result.current.sortDir).toBe('asc')
    expect(result.current.currentPage).toBe(3)
    expect(result.current.searchQuery).toBe('alice')
  })

  it('非法 sort 值被忽略（防 URL 注入未知列导致 API 400）', () => {
    window.history.replaceState(null, '', '/?sort=__proto__&order=sideways')
    const { result } = setup()
    expect(result.current.sortColumn).toBe('score')
    expect(result.current.sortDir).toBe('desc')
  })

  it('合法 ?preset=cex_spot 生效：只留 spot 来源的 trader', () => {
    window.history.replaceState(null, '', '/?preset=cex_spot')
    const { result } = setup()
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['spot-1'])
  })

  it('指标类 preset（high_pnl）生效：pnl>=10000 才保留（回归锁：曾只传 {source} 致 4/8 预设失效）', () => {
    // 2026-07-03 修复:此前 presetConfig.filter({ source }) 让 pnl/win_rate/arena_score
    // 全 undefined → metric 预设 0 匹配 → 空结果 fallback 全量透传 + auto-clear 清掉预设。
    // 修复后传完整 trader,high_pnl 只留 fut-1(pnl 20000),预设保留在 localStorage。
    window.history.replaceState(null, '', '/?preset=high_pnl')
    const { result } = setup()
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1'])
    // 注:URL 恢复的 preset 不自动写 localStorage(只有用户主动选择才持久化)
  })

  it('非法 preset 被 isValidPresetId 拒绝，全量透传', () => {
    window.history.replaceState(null, '', '/?preset=bogus_preset')
    const { result } = setup()
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
  })

  it('preset 无匹配时如实为空（不静默放行全部），并标记为有效筛选', () => {
    window.history.replaceState(null, '', '/?preset=onchain_dex')
    const { result } = setup([trader('fut-only', { source: 'binance_futures' })])
    expect(result.current.filteredTraders).toHaveLength(0)
    expect(result.current.hasCohortFilters).toBe(true)
  })

  it('旧 UI 存下的 preset 偏好被忽略并清理（无可见入口时不得隐形筛选）', () => {
    window.localStorage.setItem('ranking-preset', 'cex_spot')
    const { result } = setup()
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
    expect(result.current.hasCohortFilters).toBe(false)
    expect(window.localStorage.getItem('ranking-preset')).toBeNull()
  })

  it('?ex=binance-futures 解析为规范 slug 并做客户端过滤（无 fetchPage 时）', () => {
    window.history.replaceState(null, '', '/?ex=binance-futures')
    const { result } = setup()
    expect(result.current.selectedExchange).toBe('binance_futures')
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1'])
  })

  it('交易所在本页无匹配时如实为空，不静默回退成全部', () => {
    window.history.replaceState(null, '', '/?ex=gate')
    const { result } = setup()
    expect(result.current.selectedExchange).toBe('gateio')
    expect(result.current.filteredTraders).toEqual([])
  })

  it('legacy ?exchange=binance 走服务端通道：成功后才设置 selectedExchange', async () => {
    // 旧分享链接 /?exchange=binance 仍要能用 — alias binance → binance_futures
    window.history.replaceState(null, '', '/?exchange=binance')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.selectedExchange).toBe('binance_futures')
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      exchange: 'binance_futures',
      filters: null,
    })
  })

  it('高级筛选的多选交易所写入 fex，不占用服务端 exchange 参数，并能从 fex 恢复', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    act(() => result.current.handleFilterChange({ exchange: ['bybit', 'hyperliquid'] }))
    act(() => {
      jest.advanceTimersByTime(400)
    })
    const params = new URLSearchParams(window.location.search)
    expect(params.get('fex')).toBe('bybit,hyperliquid')
    expect(params.get('exchange')).toBeNull()
    expect(params.get('ex')).toBeNull()

    mockFetchPage.mockClear()
    window.localStorage.clear()
    const reloaded = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(reloaded.result.current.filterConfig.exchange).toEqual(['bybit', 'hyperliquid'])
    expect(reloaded.result.current.selectedExchange).toBeNull()
  })

  it('URL 为空时从 localStorage 恢复 filterConfig（用户偏好跨会话保留）', () => {
    window.localStorage.setItem('ranking-filter-config', JSON.stringify({ min_pnl: 5000 }))
    const { result } = setup()
    expect(result.current.filterConfig).toEqual({ min_pnl: 5000 })
    // min_pnl>=5000：fut-1(20000) 和 web3-1(8000)
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1', 'web3-1'])
  })

  it('ignores and clears the legacy persisted exchange (no invisible exchange scope)', async () => {
    window.localStorage.setItem('ranking-exchange', 'binance-futures')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage, initialPageIndex: 0 })

    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.selectedExchange).toBeNull()
    expect(mockFetchPage).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('ranking-exchange')).toBeNull()
  })

  it('does not layer a persisted exchange over a range/page deep link', async () => {
    window.history.replaceState(null, '', '/?range=30D&page=3')
    window.localStorage.setItem('ranking-exchange', 'binance-futures')
    const { result } = setup(FIXTURES, {
      fetchPage: mockFetchPage,
      initialPageIndex: 2,
    })

    await act(async () => {
      await Promise.resolve()
    })

    // The server snapshot is the URL's all-source page 3. Browser storage
    // may not silently turn that into Binance page 3.
    expect(result.current.selectedExchange).toBeNull()
    expect(mockFetchPage).not.toHaveBeenCalled()
    expect(new URLSearchParams(window.location.search).get('page')).toBe('3')
  })
})

// ---------------------------------------------------------------------------
describe('分类过滤（filterByCategory 真实实现）', () => {
  it('客户端模式：futures/spot/web3 各自过滤正确', () => {
    const { result } = setup()
    act(() => result.current.setCategory('futures'))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1', 'fut-2'])
    act(() => result.current.setCategory('spot'))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['spot-1'])
    act(() => result.current.setCategory('web3'))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['web3-1'])
  })

  it('服务端模式：setCategory 把 web3 映射为 onchain 传给 fetchPage，客户端不再二次过滤', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      result.current.setCategory('web3')
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenCalledWith(0, { category: 'onchain', exchange: undefined })
    expect(result.current.currentPage).toBe(1)
    expect(new URLSearchParams(window.location.search).get('category')).toBe('onchain')
    // API 已按分类过滤，客户端跳过 — 否则双重过滤会把返回页过滤成空
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
  })
})

// ---------------------------------------------------------------------------
describe('高级筛选 handleFilterChange', () => {
  it('roi_min 过滤生效并持久化到 localStorage', () => {
    const { result } = setup()
    act(() => result.current.handleFilterChange({ roi_min: 60 }))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1', 'web3-1'])
    expect(window.localStorage.getItem('ranking-filter-config')).toBe(
      JSON.stringify({ roi_min: 60 })
    )
    // 清空 config → 移除持久化，避免下次会话恢复出幽灵筛选
    act(() => result.current.handleFilterChange({}))
    expect(result.current.hasActiveFilters).toBe(false)
    expect(window.localStorage.getItem('ranking-filter-config')).toBeNull()
  })

  it('ROI 条件不会把 unknown 当作 0 放行', () => {
    const withUnknownRoi = [...FIXTURES, trader('unknown-roi', { roi: null })]
    const { result } = setup(withUnknownRoi)

    act(() => result.current.handleFilterChange({ roi_min: 0 }))
    expect(result.current.filteredTraders.map((t) => t.id)).not.toContain('unknown-roi')

    act(() => result.current.handleFilterChange({ roi_max: 1_000 }))
    expect(result.current.filteredTraders.map((t) => t.id)).not.toContain('unknown-roi')
  })

  it('grade 过滤按真实评分等级（S >= 90）；unknown score 不匹配任何等级', () => {
    const withNullScore = [...FIXTURES, trader('no-score', { arena_score: null })]
    const { result } = setup(withNullScore)
    act(() => result.current.handleFilterChange({ grade: 'S' }))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1'])
  })

  it('exchange 数组过滤走 resolveExchangeSlug（hyphen slug 也能命中下划线 source）', () => {
    const { result } = setup()
    act(() => result.current.handleFilterChange({ exchange: ['binance-futures'] }))
    expect(result.current.filteredTraders.map((t) => t.id)).toEqual(['fut-1'])
  })
})

// ---------------------------------------------------------------------------
describe('server-side filters (audit P2-5)', () => {
  it('sends advanced filters to the API for page 0 (debounced) and never re-filters the page', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    mockFetchPage.mockClear()

    act(() => result.current.handleFilterChange({ roi_min: 6 }))
    act(() => result.current.handleFilterChange({ roi_min: 60, exchange: ['binance-futures'] }))
    expect(mockFetchPage).not.toHaveBeenCalled()
    await act(async () => {
      jest.advanceTimersByTime(400)
      await Promise.resolve()
    })
    // One request, for the final state, in canonical form (alias resolved).
    expect(mockFetchPage).toHaveBeenCalledTimes(1)
    expect(mockFetchPage).toHaveBeenCalledWith(0, { filters: 'fex=binance_futures&roi_min=60' })
    // The API rows are the filtered cohort: no client-side narrowing of them.
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
    expect(result.current.hasCohortFilters).toBe(true)
    expect(result.current.currentPage).toBe(1)
  })

  describe('rank board (#728)', () => {
    it('?board=usdx restores the USDx board and requests it', async () => {
      window.history.replaceState(null, '', '/?board=usdx')
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        await Promise.resolve()
      })
      expect(result.current.rankBoard).toBe('usdx')
      expect(mockFetchPage).toHaveBeenCalledWith(
        0,
        expect.objectContaining({ filters: 'board=usdx' })
      )
    })

    it('an unknown board value is the dollar board, with no request of its own', () => {
      window.history.replaceState(null, '', '/?board=eur')
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      expect(result.current.rankBoard).toBe('usd')
    })

    it('switching boards fetches page one of the other board, keeping filters', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handlePageChange(3)
        await Promise.resolve()
      })
      mockFetchPage.mockClear()
      await act(async () => {
        result.current.handleRankBoardChange('usdx')
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(0, {
        category: undefined,
        sortBy: 'arena_score',
        sortDir: 'desc',
        filters: 'board=usdx',
      })
      expect(result.current.rankBoard).toBe('usdx')
      expect(result.current.currentPage).toBe(1)
      mockFetchPage.mockClear()
      await act(async () => {
        result.current.handleRankBoardChange('usd')
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(0, expect.objectContaining({ filters: null }))
    })
  })

  describe('trading-style category (#1621)', () => {
    it('a chip fetches page one of the style cohort, then commits the chip, page and URL', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handlePageChange(3)
        await Promise.resolve()
      })
      mockFetchPage.mockClear()
      await act(async () => {
        result.current.handleStyleCategoryChange('short_term')
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(0, {
        category: undefined,
        sortBy: 'arena_score',
        sortDir: 'desc',
        filters: 'style=short_term',
      })
      expect(result.current.styleCategory).toBe('short_term')
      expect(result.current.currentPage).toBe(1)
      expect(result.current.hasCohortFilters).toBe(true)
      act(() => {
        jest.advanceTimersByTime(300)
      })
      expect(new URLSearchParams(window.location.search).get('style')).toBe('short_term')
      expect(new URLSearchParams(window.location.search).get('page')).toBeNull()

      // Later pages keep the style filter.
      mockFetchPage.mockClear()
      await act(async () => {
        result.current.handlePageChange(2)
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(
        1,
        expect.objectContaining({ filters: 'style=short_term' })
      )

      // "All" clears it from the request and the URL.
      mockFetchPage.mockClear()
      await act(async () => {
        result.current.handleStyleCategoryChange(null)
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(0, expect.objectContaining({ filters: null }))
      expect(result.current.styleCategory).toBeNull()
      act(() => {
        jest.advanceTimersByTime(300)
      })
      expect(new URLSearchParams(window.location.search).get('style')).toBeNull()
    })

    it('keeps the old chip and URL when the style request fails', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      mockFetchPage.mockResolvedValueOnce(false)
      await act(async () => {
        result.current.handleStyleCategoryChange('swing')
        await Promise.resolve()
      })
      expect(result.current.styleCategory).toBeNull()
      act(() => {
        jest.advanceTimersByTime(300)
      })
      expect(new URLSearchParams(window.location.search).get('style')).toBeNull()
    })

    it('combines with advanced filters in one canonical query', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handleFilterChange({ min_score: 50 })
        jest.advanceTimersByTime(400)
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleStyleCategoryChange('aggressive')
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(
        0,
        expect.objectContaining({ filters: 'min_score=50&style=aggressive' })
      )
    })

    it('?style= restores a category and requests that cohort', async () => {
      window.history.replaceState(null, '', '/?style=high_leverage')
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        await Promise.resolve()
      })
      expect(result.current.styleCategory).toBe('high_leverage')
      expect(mockFetchPage).toHaveBeenCalledWith(
        0,
        expect.objectContaining({ filters: 'style=high_leverage' })
      )
    })

    it('drops a retired heuristic style from the URL without filtering or fetching', () => {
      window.history.replaceState(null, '', '/?style=scalper&sort=roi')
      const { result } = setup(FIXTURES)
      expect(result.current.styleCategory).toBeNull()
      const params = new URLSearchParams(window.location.search)
      expect(params.get('style')).toBeNull()
      expect(params.get('sort')).toBe('roi')
    })

    it('reset clears the style category with the other filters', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handleStyleCategoryChange('intraday')
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleResetFilters()
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(0, expect.objectContaining({ filters: null }))
      expect(result.current.styleCategory).toBeNull()
      act(() => {
        jest.advanceTimersByTime(300)
      })
      expect(new URLSearchParams(window.location.search).get('style')).toBeNull()
    })
  })

  describe('idle-window tail', () => {
    it('expands in place: same page, now with idle rows requested, and collapses back to it', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handlePageChange(81)
        await Promise.resolve()
      })
      mockFetchPage.mockClear()

      await act(async () => {
        result.current.handleShowIdle(true)
        await Promise.resolve()
      })
      // Page 81 (index 80) again — not page 1 — with idle rows included.
      expect(mockFetchPage).toHaveBeenLastCalledWith(80, {
        category: undefined,
        sortBy: 'arena_score',
        sortDir: 'desc',
        filters: 'idle=1',
      })
      expect(result.current.showIdle).toBe(true)
      expect(result.current.currentPage).toBe(81)

      // Read on into the idle rows, then collapse: back to where it was expanded.
      await act(async () => {
        result.current.handlePageChange(120)
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleShowIdle(false)
        await Promise.resolve()
      })
      expect(mockFetchPage).toHaveBeenLastCalledWith(80, {
        category: undefined,
        sortBy: 'arena_score',
        sortDir: 'desc',
        filters: null,
      })
      expect(result.current.currentPage).toBe(81)
    })

    it('collapses to page 1 when the reader moved to another board since expanding', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handlePageChange(81)
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleShowIdle(true)
        await Promise.resolve()
      })
      // Another board: the remembered page 81 belonged to the previous one.
      await act(async () => {
        result.current.setCategory('spot')
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleShowIdle(false)
        await Promise.resolve()
      })
      expect(mockFetchPage.mock.calls.at(-1)?.[0]).toBe(0)
      expect(result.current.currentPage).toBe(1)
    })

    it('does not request idle rows while a filter or another sort is active', async () => {
      const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
      await act(async () => {
        result.current.handleShowIdle(true)
        await Promise.resolve()
      })
      await act(async () => {
        result.current.handleSortChange('roi', 'desc')
        await Promise.resolve()
      })
      expect(mockFetchPage.mock.calls.at(-1)?.[1]).toMatchObject({ sortBy: 'roi', filters: null })

      await act(async () => {
        result.current.handleSortChange('score', 'desc')
        await Promise.resolve()
      })
      act(() => result.current.handleFilterChange({ min_win_rate: 55 }))
      await act(async () => {
        jest.advanceTimersByTime(400)
        await Promise.resolve()
      })
      expect(mockFetchPage.mock.calls.at(-1)?.[1]).toMatchObject({ filters: 'min_wr=55' })
    })
  })

  it('keeps the filters on sort and page requests so later pages stay filtered', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    act(() => result.current.handleFilterChange({ min_win_rate: 55 }))
    await act(async () => {
      jest.advanceTimersByTime(400)
      await Promise.resolve()
    })
    await act(async () => {
      result.current.handlePageChange(3)
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(2, {
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      filters: 'min_wr=55',
    })
    await act(async () => {
      result.current.handleSortChange('roi', 'desc')
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(0, {
      category: undefined,
      sortBy: 'roi',
      sortDir: 'desc',
      filters: 'min_wr=55',
    })
  })

  it('a ?preset= link loads the preset cohort from the API instead of filtering 50 rows', async () => {
    window.history.replaceState(null, '', '/?preset=high_pnl')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      exchange: undefined,
      filters: 'preset=high_pnl',
    })
    expect(result.current.filteredTraders).toHaveLength(FIXTURES.length)
  })

  it('drops a stored exchange the API does not accept instead of failing the page', async () => {
    window.history.replaceState(null, '', '/?fex=not_a_source,bybit')
    setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenCalledWith(0, expect.objectContaining({ filters: 'fex=bybit' }))
  })

  it('an unknown ?ex= shows the full board and drops the scope instead of a load error', async () => {
    // /rankings/<x> redirects to /?ex=<x> for any x; a stale or mistyped link
    // must not end on "failed to load rankings" (the API answers 400).
    window.history.replaceState(null, '', '/?ex=does-not-exist-xyz&sort=roi')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.selectedExchange).not.toBe('does_not_exist_xyz')
    expect(mockFetchPage).toHaveBeenCalledWith(
      0,
      expect.objectContaining({ exchange: undefined, sortBy: 'roi' })
    )
    expect(window.location.search).toBe('?sort=roi')
  })

  it('a known exchange alias in ?ex= still scopes the board', async () => {
    window.history.replaceState(null, '', '/?ex=binance')
    setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenCalledWith(
      0,
      expect.objectContaining({ exchange: 'binance_futures' })
    )
    expect(window.location.search).toBe('?ex=binance')
  })
})

// ---------------------------------------------------------------------------
describe('排序 / 分页 / 搜索', () => {
  it('handleSortChange 成功后更新状态、重置页码，并把列名映射为 API 字段', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      result.current.handleSortChange('winrate', 'asc')
      await Promise.resolve()
    })
    expect(result.current.sortColumn).toBe('winrate')
    expect(result.current.sortDir).toBe('asc')
    expect(result.current.currentPage).toBe(1)
    // winrate → win_rate：API 的排序字段是 snake_case
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      category: undefined,
      sortBy: 'win_rate',
      sortDir: 'asc',
      filters: null,
    })
  })

  it('排序状态经 300ms 防抖同步到 URL（分享链接携带排序）', () => {
    const { result } = setup()
    act(() => result.current.handleSortChange('roi', 'asc'))
    act(() => {
      jest.advanceTimersByTime(300)
    })
    const params = new URLSearchParams(window.location.search)
    expect(params.get('sort')).toBe('roi')
    expect(params.get('order')).toBe('asc')
  })

  it('handlePageChange 成功后把 1-based UI 页码转成 0-based API 页码，且带上当前排序', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      result.current.handleSortChange('roi', 'desc')
      await Promise.resolve()
    })
    mockFetchPage.mockClear()
    await act(async () => {
      result.current.handlePageChange(3)
      await Promise.resolve()
    })
    expect(result.current.currentPage).toBe(3)
    expect(mockFetchPage).toHaveBeenCalledWith(2, {
      category: undefined,
      sortBy: 'roi',
      sortDir: 'desc',
      filters: null,
    })
  })

  it('does not relabel visible rows as a new page or sort when the cohort request fails', async () => {
    mockFetchPage.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })

    act(() => result.current.handlePageChange(3))
    act(() => result.current.handleSortChange('roi', 'asc'))
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.currentPage).toBe(1)
    expect(result.current.sortColumn).toBe('score')
    expect(result.current.sortDir).toBe('desc')
    expect(new URLSearchParams(window.location.search).get('page')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('sort')).toBeNull()
  })

  it('keeps old page and sort labels while the next cohort request is still pending', async () => {
    let resolvePage!: (succeeded: boolean) => void
    let resolveSort!: (succeeded: boolean) => void
    mockFetchPage
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolvePage = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSort = resolve
          })
      )
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })

    act(() => result.current.handlePageChange(3))
    expect(result.current.currentPage).toBe(1)
    resolvePage(true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.currentPage).toBe(3)

    act(() => result.current.handleSortChange('roi', 'asc'))
    expect(result.current.sortColumn).toBe('score')
    expect(result.current.sortDir).toBe('desc')
    resolveSort(true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.sortColumn).toBe('roi')
    expect(result.current.sortDir).toBe('asc')
    expect(result.current.currentPage).toBe(1)
  })

  it('loads a direct URL target before reporting its page/sort and retries that same target', async () => {
    const settled = jest.fn()
    window.history.replaceState(null, '', '/?sort=roi&order=asc&page=3&category=futures')
    mockFetchPage.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const { result, rerender } = setup(FIXTURES, {
      fetchPage: mockFetchPage,
      initialPageIndex: 2,
      requiresInitialCohortFetch: true,
      onInitialCohortSettled: settled,
    })

    await act(async () => {
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(2, {
      category: 'futures',
      sortBy: 'roi',
      sortDir: 'asc',
      exchange: undefined,
      filters: null,
    })
    expect(settled).toHaveBeenLastCalledWith(false)

    rerender({
      traders: FIXTURES,
      activeTimeRange: '90D',
      fetchPage: mockFetchPage,
      initialPageIndex: 2,
      requiresInitialCohortFetch: true,
      onInitialCohortSettled: settled,
      initialCohortAttempt: 1,
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(2, {
      category: 'futures',
      sortBy: 'roi',
      sortDir: 'asc',
      exchange: undefined,
      filters: null,
    })
    expect(settled).toHaveBeenLastCalledWith(true)
    expect(result.current.currentPage).toBe(3)
    expect(result.current.sortColumn).toBe('roi')
  })

  it('normalizes legacy alpha URLs to score and never sends alpha to the API', async () => {
    window.history.replaceState(null, '', '/?sort=alpha&page=2')
    const { result } = setup(FIXTURES, {
      fetchPage: mockFetchPage,
      initialPageIndex: 1,
      requiresInitialCohortFetch: true,
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.sortColumn).toBe('score')
    expect(mockFetchPage).toHaveBeenLastCalledWith(1, {
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      exchange: undefined,
      filters: null,
    })
    expect(new URLSearchParams(window.location.search).get('sort')).toBe('score')
  })

  it('renders page one in the first committed range-switch frame, before its effect reset', () => {
    const renderedPages: number[] = []
    const { rerender } = renderHook(
      ({ range }: { range: TimeRange }) => {
        const filters = useRankingFilters({
          traders: FIXTURES,
          activeTimeRange: range,
          initialPageIndex: 2,
        })
        renderedPages.push(filters.currentPage)
        return filters
      },
      { initialProps: { range: '90D' as TimeRange } }
    )
    expect(renderedPages.at(-1)).toBe(3)

    const renderCountBeforeRangeCommit = renderedPages.length
    rerender({ range: '30D' })
    // Index immediately after rerender is the pre-effect render. A delayed
    // effect-only reset would leave 3 here and momentarily label 30D p0 rows
    // as page 3 in the browser.
    expect(renderedPages[renderCountBeforeRangeCommit]).toBe(1)
  })

  it('server search fallback goes to searchMatchesElsewhere, never into the ranked rows', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      // The real /api/search `success()` envelope.
      json: async () => ({
        success: true,
        data: {
          results: {
            traders: [{ id: 'bybit:far-away', title: '@FarAway', meta: { platform: 'bybit' } }],
          },
        },
      }),
    })
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    act(() => result.current.handleSearchChange('faraway'))
    await act(async () => {
      jest.advanceTimersByTime(500)
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/search?q=faraway'),
      expect.anything()
    )
    expect(result.current.searchMatchesElsewhere.map((t) => t.id)).toEqual(['far-away'])
    expect(result.current.filteredTraders.map((t) => t.id)).not.toContain('far-away')
  })

  it('a display-name match on this page is a page match: no site-wide fallback request', async () => {
    const rows = [trader('0xabc', { handle: '0xabc', display_name: 'Satoshi Desk' })]
    const { result } = setup(rows, { fetchPage: mockFetchPage })
    act(() => result.current.handleSearchChange('satoshi'))
    await act(async () => {
      jest.advanceTimersByTime(500)
      await Promise.resolve()
    })
    expect(mockFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/search'),
      expect.anything()
    )
    expect(result.current.searchMatchesElsewhere).toEqual([])
  })

  it('handleSearchChange 设置 query 并重置页码（新搜索不该停留在旧页）', () => {
    const { result } = setup()
    act(() => result.current.handlePageChange(5))
    act(() => result.current.handleSearchChange('fut-1'))
    expect(result.current.searchQuery).toBe('fut-1')
    expect(result.current.currentPage).toBe(1)
  })
})

// ---------------------------------------------------------------------------
describe('Pro 门控', () => {
  it('免费用户也看到完整的服务端页（无客户端截断）', () => {
    const many = Array.from({ length: 60 }, (_, i) => trader(`t-${i}`, { source: 'bybit' }))
    mockIsPro = false
    const free = setup(many, { fetchPage: mockFetchPage })
    expect(free.result.current.filteredTraders).toHaveLength(60)
  })

  it('handleProRequired 只埋点不弹 toast（漏斗从 paywall_blocked 开始）', () => {
    const { result } = setup()
    act(() => result.current.handleProRequired())
    expect(trackEvent).toHaveBeenCalledWith('paywall_blocked', {
      source: 'home_ranking_filters',
    })
    expect(mockShowToast).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('保存筛选器 API', () => {
  it('未登录保存 → pleaseLogin toast，且不发请求（避免必 401 的无效调用）', async () => {
    mockAuthHeaders = null
    const { result } = setup()
    await act(async () => {
      await result.current.handleSaveFilter('my filter')
    })
    expect(mockShowToast).toHaveBeenCalledWith('pleaseLogin', 'error')
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('保存成功 → POST /api/saved-filters + 本地列表追加 + 成功 toast', async () => {
    const saved = { id: 'f1', name: 'my filter', filter_config: { roi_min: 60 } }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { filter: saved, created: true } }),
    })
    const { result } = setup()
    act(() => result.current.handleFilterChange({ roi_min: 60 }))
    await act(async () => {
      await result.current.handleSaveFilter('my filter')
    })
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/saved-filters',
      expect.objectContaining({ method: 'POST' })
    )
    const body = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)
    expect(body).toEqual({
      name: 'my filter',
      description: undefined,
      filter_config: { roi_min: 60 },
    })
    expect(result.current.savedFilters).toEqual([saved])
    expect(mockShowToast).toHaveBeenCalledWith('filterSaved', 'success')
  })

  it('保存失败（服务端返回 error 字段）→ 用服务端消息弹错误 toast', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'limit reached' }),
    })
    const { result } = setup()
    await act(async () => {
      await result.current.handleSaveFilter('my filter')
    })
    expect(result.current.savedFilters).toEqual([])
    expect(mockShowToast).toHaveBeenCalledWith('limit reached', 'error')
  })

  it('删除成功 → DELETE 带 id 查询参数 + 本地列表移除', async () => {
    const saved = { id: 'f1', name: 'n', filter_config: {} }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { filter: saved, created: true } }),
    })
    const { result } = setup()
    await act(async () => {
      await result.current.handleSaveFilter('n')
    })
    expect(result.current.savedFilters).toHaveLength(1)

    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    await act(async () => {
      await result.current.handleDeleteFilter('f1')
    })
    expect(mockFetch).toHaveBeenLastCalledWith(
      '/api/saved-filters?id=f1',
      expect.objectContaining({ method: 'DELETE' })
    )
    expect(result.current.savedFilters).toEqual([])
  })

  it('保存接口 2xx 但没带 filter → 不往列表里塞空值，弹失败 toast', async () => {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: {} }) })
    const { result } = setup()
    await act(async () => {
      await result.current.handleSaveFilter('my filter')
    })
    expect(result.current.savedFilters).toEqual([])
    expect(mockShowToast).toHaveBeenCalledWith('saveFailed', 'error')
  })

  it('打开高级筛选面板 → GET /api/saved-filters 读回已保存的筛选', async () => {
    const saved = { id: 'f1', name: 'kept', filter_config: { roi_min: 10 } }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { filters: [saved] } }),
    })
    const { result } = setup()
    expect(mockFetch).not.toHaveBeenCalled()
    await act(async () => {
      result.current.handleFilterToggle()
    })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/saved-filters',
      expect.objectContaining({ headers: { Authorization: 'Bearer test' } })
    )
    expect(result.current.savedFilters).toEqual([saved])
  })

  it('未登录打开面板 → 不发读取请求', async () => {
    mockAuthHeaders = null
    const { result } = setup()
    await act(async () => {
      result.current.handleFilterToggle()
    })
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('换账号 → 上一个账号的筛选立刻不可见，即使新账号的读取失败', async () => {
    const saved = { id: 'f1', name: 'a-only', filter_config: { roi_min: 10 } }
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { filters: [saved] } }),
    })
    const { result, rerender } = setup()
    await act(async () => {
      result.current.handleFilterToggle()
    })
    expect(result.current.savedFilters).toEqual([saved])

    mockUserId = 'user-b'
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    await act(async () => {
      rerender({ traders: FIXTURES, activeTimeRange: '90D' as TimeRange })
    })
    expect(result.current.savedFilters).toEqual([])
  })

  it('删除先完成、较早发出的读取后返回 → 不把已删除的筛选加回来', async () => {
    const saved = { id: 'f1', name: 'n', filter_config: {} }
    let resolveList: (value: unknown) => void = () => {}
    mockFetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveList = resolve
      })
    )
    const { result } = setup()
    await act(async () => {
      result.current.handleFilterToggle()
    })

    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    await act(async () => {
      await result.current.handleDeleteFilter('f1')
    })
    await act(async () => {
      resolveList({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { filters: [saved] } }),
      })
    })
    expect(result.current.savedFilters).toEqual([])
  })

  it('A 账号发出的删除在换到 B 之后才完成 → 不动 B 的列表', async () => {
    const bFilter = { id: 'b1', name: 'b-only', filter_config: { roi_min: 5 } }
    let resolveDelete: (value: unknown) => void = () => {}
    mockFetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveDelete = resolve
      })
    )
    const { result, rerender } = setup()
    let pendingDelete: Promise<void> = Promise.resolve()
    act(() => {
      pendingDelete = result.current.handleDeleteFilter('a1')
    })

    mockUserId = 'user-b'
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { filters: [bFilter] } }),
    })
    await act(async () => {
      rerender({ traders: FIXTURES, activeTimeRange: '90D' as TimeRange })
    })
    await act(async () => {
      result.current.handleFilterToggle()
    })
    expect(result.current.savedFilters).toEqual([bFilter])

    await act(async () => {
      resolveDelete({ ok: true, json: async () => ({}) })
      await pendingDelete
    })
    expect(result.current.savedFilters).toEqual([bFilter])
  })

  it('读取失败（5xx）→ 列表保持为空且不抛错', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    const { result } = setup()
    await act(async () => {
      result.current.handleFilterToggle()
    })
    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(result.current.savedFilters).toEqual([])
  })
})

// ---------------------------------------------------------------------------
describe('重置与外部事件', () => {
  it('handleResetFilters 在完整 all/score cohort 成功后才清空 UI，并显式清除 sticky filters', async () => {
    window.history.replaceState(null, '', '/?ex=binance-futures&roi_min=60')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    mockFetchPage.mockClear()
    await act(async () => {
      result.current.handleResetFilters()
      await Promise.resolve()
    })
    expect(result.current.hasActiveFilters).toBe(false)
    expect(result.current.selectedExchange).toBeNull()
    expect(result.current.category).toBe('all')
    expect(result.current.sortColumn).toBe('score')
    expect(result.current.sortDir).toBe('desc')
    // Every server cohort dimension is explicit — otherwise a previous ROI
    // sticky sort can return under a newly reset Score label.
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      exchange: undefined,
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      filters: null,
    })
  })

  it('a failed reset retains the old displayed sort/filter state', async () => {
    window.history.replaceState(null, '', '/?sort=roi&order=asc&ex=binance-futures')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    mockFetchPage.mockReset()
    mockFetchPage.mockResolvedValue(false)

    await act(async () => {
      result.current.handleResetFilters()
      await Promise.resolve()
    })

    expect(result.current.sortColumn).toBe('roi')
    expect(result.current.sortDir).toBe('asc')
    expect(result.current.selectedExchange).toBe('binance_futures')
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      exchange: undefined,
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      filters: null,
    })
  })

  it('arena:filter-exchange 事件（交易所合作栏点击）成功后设置筛选并触发服务端拉取', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('arena:filter-exchange', { detail: { exchange: 'bybit' } })
      )
      await Promise.resolve()
    })
    expect(result.current.selectedExchange).toBe('bybit')
    expect(mockFetchPage).toHaveBeenCalledWith(0, { exchange: 'bybit', category: undefined })
    expect(new URLSearchParams(window.location.search).get('ex')).toBe('bybit')
    expect(new URLSearchParams(window.location.search).get('page')).toBeNull()
  })

  it('switching category leaves the exchange scope so the tab label matches the rows', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('arena:filter-exchange', { detail: { exchange: 'bybit' } })
      )
      await Promise.resolve()
    })
    expect(result.current.selectedExchange).toBe('bybit')
    await act(async () => {
      result.current.setCategory('spot')
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(0, { category: 'spot', exchange: undefined })
    expect(result.current.category).toBe('spot')
    expect(result.current.selectedExchange).toBeNull()
    const params = new URLSearchParams(window.location.search)
    expect(params.get('ex')).toBeNull()
    expect(params.get('category')).toBe('spot')
  })

  it('picking an exchange resets the category tab to all (API ignores category for exchange)', async () => {
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      result.current.setCategory('spot')
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('arena:filter-exchange', { detail: { exchange: 'bybit' } })
      )
      await Promise.resolve()
    })
    expect(result.current.category).toBe('all')
    expect(new URLSearchParams(window.location.search).get('category')).toBeNull()
  })

  it('?ex= with ?category= keeps the exchange cohort and labels it all-category', async () => {
    window.history.replaceState(null, '', '/?ex=bybit&category=spot')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.category).toBe('all')
    expect(mockFetchPage).toHaveBeenCalledWith(0, {
      category: undefined,
      sortBy: 'arena_score',
      sortDir: 'desc',
      exchange: 'bybit',
      filters: null,
    })
  })

  it('clearExchange drops only the exchange scope after the unscoped page lands', async () => {
    window.history.replaceState(null, '', '/?ex=bybit')
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current.selectedExchange).toBe('bybit')
    await act(async () => {
      result.current.clearExchange()
      await Promise.resolve()
    })
    expect(mockFetchPage).toHaveBeenLastCalledWith(0, { exchange: undefined, category: undefined })
    expect(result.current.selectedExchange).toBeNull()
    expect(new URLSearchParams(window.location.search).get('ex')).toBeNull()
  })

  it('an exchange marquee failure leaves the existing URL and displayed cohort untouched', async () => {
    window.history.replaceState(null, '', '/?range=30D&page=3')
    mockFetchPage.mockResolvedValue(false)
    const { result } = setup(FIXTURES, { fetchPage: mockFetchPage })
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('arena:filter-exchange', {
          detail: { exchange: 'bybit', timeRange: '30D' },
        })
      )
      await Promise.resolve()
    })

    expect(result.current.selectedExchange).toBeNull()
    const params = new URLSearchParams(window.location.search)
    expect(params.get('range')).toBe('30D')
    expect(params.get('page')).toBe('3')
    expect(params.get('ex')).toBeNull()
  })

  it('formatLastUpdated 按时间差返回对应文案 key（表尾新鲜度提示）', () => {
    const { result } = setup()
    const fmt = result.current.formatLastUpdated
    const now = Date.now()
    expect(fmt(null)).toBeNull()
    expect(fmt(new Date(now - 30_000).toISOString())).toBe('justUpdated')
    expect(fmt(new Date(now - 5 * 60_000).toISOString())).toBe('minutesAgoShort')
    expect(fmt(new Date(now - 3 * 3_600_000).toISOString())).toBe('hoursAgoShort')
    expect(fmt(new Date(now - 2 * 86_400_000).toISOString())).toBe('daysAgoShort')
  })
})
