/**
 * #897: 行情页的报错文案跟随界面语言。首屏加载失败的整页报错、以及各分区
 * 出错时的兜底提示,在中文界面下都显示中文,不再是写死的英文。
 */
import { render, screen } from '@testing-library/react'
import zh from '@/lib/i18n/zh'
import zhCore from '@/lib/i18n/zh-core'
import en from '@/lib/i18n/en'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'

let mockDict: Record<string, string> = zh
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => mockDict[key] ?? key, language: 'zh' }),
}))

jest.mock('@/lib/hooks/useMarketSpot', () => ({
  useMarketSpotData: () => ({
    data: [],
    dataUpdatedAt: 1,
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}))
jest.mock('@/lib/supabase/client', () => ({
  supabase: { auth: { getUser: () => Promise.resolve({ data: { user: null } }) } },
}))

function mockBoom(): never {
  throw new Error('section failed')
}
jest.mock('@/app/components/market/PriceTicker', () => ({
  __esModule: true,
  default: () => mockBoom(),
}))
jest.mock('@/app/components/market/CoreCards', () => ({
  __esModule: true,
  default: () => mockBoom(),
}))
jest.mock('@/app/components/market/SpotMarket', () => ({
  __esModule: true,
  default: () => mockBoom(),
}))
jest.mock('@/app/components/market/MarketSpotDataGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/app/components/market/MarketWatchlistEntry', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/market/TokenSidePanel', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/market/MobileMarketTabs', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('@/app/components/ui/PageHeader', () => ({ __esModule: true, default: () => null }))

import MarketPageClient from '../MarketPageClient'

const HAS_LATIN_WORD = /[A-Za-z]{3,}/

describe('market page error copy follows the UI language (#897)', () => {
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    mockDict = zh
    // React logs every error caught by a boundary; the throws here are intended.
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleError.mockRestore()
  })

  it('zh: a failed first load shows the Chinese title and description', () => {
    render(<MarketPageClient initialError initialSpotData={[]} />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('行情数据暂时无法显示')
    expect(alert).toHaveTextContent('未能加载行情价格，请稍后再试。')
    expect(alert).not.toHaveTextContent('Market data temporarily unavailable')
    expect(alert).not.toHaveTextContent("We couldn't load market prices")
  })

  it('zh: the full-page error is in the synchronous core dictionary', () => {
    mockDict = zhCore
    render(<MarketPageClient initialError />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('行情数据暂时无法显示')
    expect(alert).toHaveTextContent('未能加载行情价格，请稍后再试。')
  })

  it('zh: section fallbacks are in the synchronous core dictionary too', async () => {
    // A section can fail before the full dictionary has downloaded; with only
    // the core dictionary loaded the visitor must still read copy, not a key.
    mockDict = zhCore
    render(<MarketPageClient initialSpotData={[]} initialSpotDataUpdatedAt={1} />)

    expect(await screen.findByText('价格滚动条加载失败')).toBeInTheDocument()
    expect(await screen.findByText('核心指标加载失败')).toBeInTheDocument()
    expect(await screen.findByText('行情数据加载失败')).toBeInTheDocument()
    expect(screen.queryByText(/LoadFailed/)).toBeNull()
  })

  it('zh: each failing section shows its Chinese fallback', async () => {
    render(<MarketPageClient initialSpotData={[]} initialSpotDataUpdatedAt={1} />)

    expect(await screen.findByText('价格滚动条加载失败')).toBeInTheDocument()
    expect(await screen.findByText('核心指标加载失败')).toBeInTheDocument()
    expect(await screen.findByText('行情数据加载失败')).toBeInTheDocument()
    expect(screen.queryByText(/failed to load/i)).toBeNull()
  })

  it('en keeps the previous English copy', () => {
    mockDict = en
    render(<MarketPageClient initialError />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Market data temporarily unavailable')
    expect(alert).toHaveTextContent("We couldn't load market prices. Please try again in a moment.")
  })

  it.each([
    ['ja', ja],
    ['ko', ko],
  ] as const)('%s: the full-page error is translated, not English', (_lang, dict) => {
    mockDict = dict
    render(<MarketPageClient initialError />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(dict.marketDataUnavailableTitle)
    expect(alert).toHaveTextContent(dict.marketDataUnavailableDesc)
    expect(dict.marketDataUnavailableTitle).not.toMatch(HAS_LATIN_WORD)
    expect(dict.marketDataUnavailableDesc).not.toMatch(HAS_LATIN_WORD)
  })
})
