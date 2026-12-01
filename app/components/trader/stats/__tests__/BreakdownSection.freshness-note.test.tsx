/**
 * The asset-breakdown footnote must come from i18n and must not promise a
 * fixed refresh cadence (publication can pause; rows carry their own update
 * time). It used to hard-code "*数据每 1-2 小时刷新一次" in every locale.
 */
import { render, screen } from '@testing-library/react'
import en from '@/lib/i18n/en'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'
import zh from '@/lib/i18n/zh'
import { BreakdownSection } from '../components/BreakdownSection'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({
    t: (key: string) => (en as Record<string, string>)[key] ?? key,
    language: 'en',
  }),
}))

jest.mock('@/app/components/common/CryptoIcon', () => ({
  __esModule: true,
  default: () => null,
}))

const FIXED_CADENCE = /\d+\s*(?:-\s*\d+\s*)?(?:小时|hours?|時間|시간)|每\s*\d/i

describe('BreakdownSection freshness note', () => {
  it('renders the localized note without a fixed refresh cadence', () => {
    render(<BreakdownSection fallbackData={[{ symbol: 'BTC', weightPct: 100 }]} delay={0} />)

    expect(screen.getByText(en.breakdownDataFreshnessNote)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('数据每 1-2 小时刷新一次')
  })

  it.each(Object.entries({ en, zh, ja, ko }))(
    '%s note is defined and promises no fixed cadence',
    (_locale, dictionary) => {
      expect(dictionary.breakdownDataFreshnessNote).toBeTruthy()
      expect(dictionary.breakdownDataFreshnessNote).not.toMatch(FIXED_CADENCE)
    }
  )
})
