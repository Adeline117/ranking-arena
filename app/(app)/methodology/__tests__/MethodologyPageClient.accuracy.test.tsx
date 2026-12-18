import { render, screen, within } from '@testing-library/react'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import {
  ACCURACY_SPOT_CHECK,
  spotCheckMeetsGate,
  spotCheckPercent,
  spotCheckPercentOneDecimal,
  spotCheckUnitErrorKey,
} from '@/lib/rankings/accuracy-spot-check-summary'
import MethodologyPageClient from '../MethodologyPageClient'

let dictionary: Record<string, string> = {}

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => dictionary[key] ?? key }),
}))

describe('methodology page: accuracy spot check (#954)', () => {
  beforeEach(() => {
    dictionary = en as unknown as Record<string, string>
  })

  it('reports the strict agreement rates, the mismatch rates and whether the gate was met', () => {
    render(<MethodologyPageClient />)
    const section = screen.getByTestId('methodology-accuracy')

    expect(section).toHaveTextContent('Checked on 2026-12-15 (UTC)')
    expect(section).toHaveTextContent('159 trader-and-period pairs sampled, 145 compared')
    expect(section).toHaveTextContent('ROI 73%, PnL 68%')
    expect(section).toHaveTextContent(
      'ROI 2.1%, PnL 3.4%. Our limit is 2%, with no value 100 times off and no opposite sign allowed. This check did not meet that standard.'
    )
    expect(section).toHaveTextContent('2.1–23.3 hours older')
    expect(section).toHaveTextContent('ROI 98% and PnL 97% were not judged a mismatch')
  })

  it('lists checked, partly checked and board-checked sources separately (#1601)', () => {
    render(<MethodologyPageClient />)
    const section = screen.getByTestId('methodology-accuracy')
    const group = (key: string) =>
      section.querySelector(`[data-accuracy-group="${key}"]`) as HTMLElement

    expect(group('methodologyAccuracyVerified')).toHaveTextContent('Fully checked (13)')
    expect(group('methodologyAccuracyVerified')).toHaveTextContent('Binance (Futures)')
    expect(group('methodologyAccuracyVerified')).not.toHaveTextContent('Bybit')
    expect(group('methodologyAccuracyPartial')).toHaveTextContent('Partly checked (2)')
    expect(group('methodologyAccuracyPartial')).toHaveTextContent('Bitget (Futures)')

    const board = group('methodologyAccuracyBoardVerified')
    expect(board).toHaveTextContent('Checked against the exchange’s whole board (8)')
    expect(ACCURACY_SPOT_CHECK.boardVerified).toEqual([
      'htx_futures',
      'htx_spot',
      'binance_web3',
      'bitget_spot',
      'bitget_cfd',
      'phemex',
      'lbank',
      'bybit',
    ])
    for (const name of ['HTX (Futures)', 'Bitget CFD', 'Phemex', 'LBank', 'Bybit']) {
      expect(board).toHaveTextContent(name)
    }
    expect(board).toHaveTextContent('Phemex, LBank, Bybit')
  })

  it('shows no unchecked line while that list is empty, in en and zh', () => {
    expect(ACCURACY_SPOT_CHECK.unverified).toHaveLength(0)
    for (const dict of [en, zh] as unknown as Record<string, string>[]) {
      dictionary = dict
      const { unmount } = render(<MethodologyPageClient />)
      const section = screen.getByTestId('methodology-accuracy')
      expect(
        section.querySelector('[data-accuracy-group="methodologyAccuracyUnverified"]')
      ).toBeNull()
      expect(section).not.toHaveTextContent(/Could not be checked|未能核对/)
      unmount()
    }
  })

  it('does not repeat a board type the source name already carries (#1038)', () => {
    render(<MethodologyPageClient />)
    const text = screen.getByTestId('methodology-accuracy').textContent ?? ''

    expect(text).toContain('Binance (Futures)')
    expect(text).toContain('Binance Spot')
    expect(text).not.toMatch(/Spot \(Spot\)|CFD \(CFD\)|Web3 \(/)
  })

  it('leaves no unfilled placeholder and no internal source name, in zh too', () => {
    dictionary = zh as unknown as Record<string, string>
    render(<MethodologyPageClient />)
    const text = screen.getByTestId('methodology-accuracy').textContent ?? ''

    expect(text).not.toMatch(/\{\w+\}/)
    expect(text).not.toMatch(/[a-z]+_(futures|spot|cfd|web3)/)
    expect(text).toContain('完成核对的来源（13 个）')
    expect(text).toContain('整榜比对核对的来源（8 个）')
    // #1604: Chinese lists use 、, never an English comma between sources.
    expect(text).toContain('、')
    expect(text).not.toMatch(/[\u4e00-\u9fff）A-Za-z], [A-Z\u4e00-\u9fff]/)
  })

  it('links the section from the table of contents', () => {
    render(<MethodologyPageClient />)
    const toc = screen.getByRole('navigation')
    expect(within(toc).getByText('Accuracy Spot Check')).toBeInTheDocument()
    expect(document.getElementById('accuracy-check')).not.toBeNull()
  })
})

describe('accuracy spot check summary', () => {
  it('keeps a source in exactly one of the lists', () => {
    const all = [
      ...ACCURACY_SPOT_CHECK.verified,
      ...ACCURACY_SPOT_CHECK.partial,
      ...ACCURACY_SPOT_CHECK.boardVerified,
      ...ACCURACY_SPOT_CHECK.unverified,
    ]
    expect(new Set(all).size).toBe(all.length)
  })

  it('says "no unit errors" only for a zero count, and the page shows that line', () => {
    expect(spotCheckUnitErrorKey(0)).toBe('methodologyAccuracyUnitNone')
    expect(spotCheckUnitErrorKey(2)).toBe('methodologyAccuracyUnitSome')
    for (const dictionary of [en, zh] as unknown as Record<string, string>[]) {
      expect(dictionary.methodologyAccuracyUnitSome).toContain('{unitErrors}')
      expect(dictionary.methodologyAccuracyList).not.toMatch(/unit error|单位错误/i)
    }

    render(<MethodologyPageClient />)
    expect(screen.getByTestId('methodology-accuracy')).toHaveTextContent(
      ACCURACY_SPOT_CHECK.unitErrors === 0 ? 'No unit errors found' : '100 times off (unit errors)'
    )
  })

  it('judges the gate on mismatch share, unit errors and sign mismatches', () => {
    const base = {
      compared: 200,
      roiMismatched: 4,
      pnlMismatched: 4,
      maxMismatchPercent: 2,
      unitErrors: 0,
      oppositeSignTraders: 0,
    }
    expect(spotCheckPercentOneDecimal(3, 145)).toBe(2.1)
    expect(spotCheckMeetsGate(base)).toBe(true)
    expect(spotCheckMeetsGate({ ...base, pnlMismatched: 5 })).toBe(false)
    // Just above the limit: 4 of 199 is 2.01% and displays as 2.0.
    expect(spotCheckPercentOneDecimal(4, 199)).toBe(2)
    expect(spotCheckMeetsGate({ ...base, compared: 199 })).toBe(false)
    expect(spotCheckMeetsGate({ ...base, unitErrors: 1 })).toBe(false)
    expect(spotCheckMeetsGate({ ...base, oppositeSignTraders: 1 })).toBe(false)
    expect(spotCheckMeetsGate({ ...base, compared: 0 })).toBe(false)
  })

  it('rounds a rate to the nearest whole percent', () => {
    expect(spotCheckPercent(106, 145)).toBe(73)
    expect(spotCheckPercent(98, 145)).toBe(68)
    expect(spotCheckPercent(1, 0)).toBe(0)
  })
})
