import React from 'react'
import { render, screen } from '@testing-library/react'
import RoiBasisQualifier from '../RoiBasisQualifier'
import { parseRoiBasis, publishedRoiBasis, ROI_BASIS_COPY } from '@/lib/utils/roi-basis'
import enCore from '@/lib/i18n/en-core'
import zhCore from '@/lib/i18n/zh-core'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import ja from '@/lib/i18n/ja'
import ko from '@/lib/i18n/ko'

const tEn = (key: string) => (en as Record<string, string>)[key] ?? key

describe('parseRoiBasis / publishedRoiBasis', () => {
  it('accepts only the recorded Arena-computed basis', () => {
    expect(parseRoiBasis('peak_open_collateral_usd')).toBe('peak_open_collateral_usd')
    for (const value of [
      undefined,
      null,
      '',
      'max_capital_usd',
      'PEAK_OPEN_COLLATERAL_USD',
      1,
      {},
    ]) {
      expect(parseRoiBasis(value)).toBeNull()
    }
  })

  it('reports a basis only next to a finite ROI', () => {
    expect(publishedRoiBasis(12.5, 'peak_open_collateral_usd')).toBe('peak_open_collateral_usd')
    expect(publishedRoiBasis(0, 'peak_open_collateral_usd')).toBe('peak_open_collateral_usd')
    for (const roi of [null, undefined, Number.NaN, '12.5']) {
      expect(publishedRoiBasis(roi, 'peak_open_collateral_usd')).toBeNull()
    }
    expect(publishedRoiBasis(12.5, null)).toBeNull()
  })
})

describe('RoiBasisQualifier', () => {
  it('labels an Arena-computed ROI and explains the formula in the tooltip', () => {
    render(<RoiBasisQualifier basis="peak_open_collateral_usd" t={tEn} />)
    const el = screen.getByText('(computed by Arena)')
    expect(el).toHaveAttribute('data-roi-basis', 'peak_open_collateral_usd')
    expect(el.getAttribute('title')).toMatch(/does not publish ROI/)
    expect(el.getAttribute('title')).toMatch(/peak collateral/)
  })

  it('uses the short label when asked', () => {
    render(<RoiBasisQualifier basis="peak_open_collateral_usd" t={tEn} short />)
    expect(screen.getByText('(computed)')).toBeInTheDocument()
  })

  it("renders nothing for the exchange's own ROI or an unknown label", () => {
    const { container } = render(
      <>
        <RoiBasisQualifier basis={null} t={tEn} />
        <RoiBasisQualifier basis="max_capital_usd" t={tEn} />
      </>
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('has complete copy in every language, identical in the hydration-safe core', () => {
    for (const copy of Object.values(ROI_BASIS_COPY)) {
      for (const key of [copy.label, copy.shortLabel, copy.tooltip]) {
        for (const dictionary of [en, zh, ja, ko]) {
          expect((dictionary as Record<string, string>)[key]?.trim()).toBeTruthy()
        }
        expect((enCore as Record<string, string>)[key]).toBe((en as Record<string, string>)[key])
        expect((zhCore as Record<string, string>)[key]).toBe((zh as Record<string, string>)[key])
      }
    }
  })
})
