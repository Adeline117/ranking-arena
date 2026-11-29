import React from 'react'
import { render, screen } from '@testing-library/react'
import WinRateBasisQualifier from '../WinRateBasisQualifier'
import { parseWinRateBasis } from '@/lib/utils/win-rate-basis'
import enCore from '@/lib/i18n/en-core'
import zhCore from '@/lib/i18n/zh-core'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'

const KEYS = [
  'winRateBasisProfitableDays',
  'winRateBasisProfitableDaysShort',
  'winRateBasisProfitableDaysTooltip',
] as const

const tEn = (key: string) => (en as Record<string, string>)[key] ?? key

describe('parseWinRateBasis', () => {
  it('accepts only the recorded profitable-days basis', () => {
    expect(parseWinRateBasis('profitable_days')).toBe('profitable_days')
    for (const value of [undefined, null, '', 'trades', 'PROFITABLE_DAYS', 1, {}]) {
      expect(parseWinRateBasis(value)).toBeNull()
    }
  })
})

describe('WinRateBasisQualifier', () => {
  it('labels a profitable-days win rate and explains it in the tooltip', () => {
    render(<WinRateBasisQualifier basis="profitable_days" t={tEn} />)
    const el = screen.getByText('(by profitable days)')
    expect(el).toHaveAttribute('data-win-rate-basis', 'profitable_days')
    expect(el.getAttribute('title')).toMatch(/profitable days/)
    expect(el.getAttribute('title')).toMatch(/not the share of profitable trades/)
  })

  it('uses the short label when asked', () => {
    render(<WinRateBasisQualifier basis="profitable_days" t={tEn} short />)
    expect(screen.getByText('(days)')).toBeInTheDocument()
  })

  it.each([undefined, null, 'trades', 'garbage'])('renders nothing for basis %p', (basis) => {
    const { container } = render(<WinRateBasisQualifier basis={basis} t={tEn} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('win-rate basis copy', () => {
  it.each([
    ['English', en],
    ['Chinese', zh],
    ['Japanese', ja],
    ['Korean', ko],
  ])('has complete non-empty %s copy', (_language, dictionary) => {
    for (const key of KEYS) {
      expect((dictionary as Record<string, string>)[key]?.trim()).toBeTruthy()
    }
  })

  it('keeps hydration-safe core copy identical to the full dictionaries', () => {
    for (const key of KEYS) {
      expect(enCore[key]).toBe(en[key])
      expect(zhCore[key]).toBe(zh[key])
    }
  })
})
