import { render, screen, within } from '@testing-library/react'
import en from '@/lib/i18n/en'
import zh from '@/lib/i18n/zh'
import {
  ACCURACY_SPOT_CHECK,
  spotCheckPercent,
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

  it('reports the strict agreement rates and how many sources reached the target', () => {
    render(<MethodologyPageClient />)
    const section = screen.getByTestId('methodology-accuracy')

    expect(section).toHaveTextContent('Checked on 2026-12-15 (UTC)')
    expect(section).toHaveTextContent('160 trader-and-period pairs sampled, 146 compared')
    expect(section).toHaveTextContent('ROI 75%, PnL 62%')
    expect(section).toHaveTextContent('Sources whose ROI and PnL both reached our 98% target: 3')
    expect(section).toHaveTextContent('1.6–22.8 hours older')
    expect(section).toHaveTextContent('ROI 97% and PnL 97% were not judged a mismatch')
  })

  it('lists checked, partly checked and unchecked sources separately', () => {
    render(<MethodologyPageClient />)
    const section = screen.getByTestId('methodology-accuracy')
    const group = (key: string) =>
      section.querySelector(`[data-accuracy-group="${key}"]`) as HTMLElement

    expect(group('methodologyAccuracyVerified')).toHaveTextContent('Fully checked (12)')
    expect(group('methodologyAccuracyVerified')).toHaveTextContent('Binance (Futures)')
    expect(group('methodologyAccuracyVerified')).not.toHaveTextContent('Bybit')
    expect(group('methodologyAccuracyPartial')).toHaveTextContent('Partly checked (3)')
    expect(group('methodologyAccuracyPartial')).toHaveTextContent('Bitget (Futures)')
    expect(group('methodologyAccuracyUnverified')).toHaveTextContent('Could not be checked (8)')
    expect(group('methodologyAccuracyUnverified')).toHaveTextContent('Bybit')
    expect(group('methodologyAccuracyUnverified')).toHaveTextContent(
      'Not checked does not mean passed'
    )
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
    expect(text).toContain('完成核对的来源（12 个）')
  })

  it('links the section from the table of contents', () => {
    render(<MethodologyPageClient />)
    const toc = screen.getByRole('navigation')
    expect(within(toc).getByText('Accuracy Spot Check')).toBeInTheDocument()
    expect(document.getElementById('accuracy-check')).not.toBeNull()
  })
})

describe('accuracy spot check summary', () => {
  it('keeps a source in exactly one of the three lists', () => {
    const all = [
      ...ACCURACY_SPOT_CHECK.verified,
      ...ACCURACY_SPOT_CHECK.partial,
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

  it('rounds a rate to the nearest whole percent', () => {
    expect(spotCheckPercent(109, 146)).toBe(75)
    expect(spotCheckPercent(90, 146)).toBe(62)
    expect(spotCheckPercent(1, 0)).toBe(0)
  })
})
