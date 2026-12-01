import { readFileSync } from 'fs'
import path from 'path'
import { render } from '@testing-library/react'
import FundingRatesClient from '../FundingRatesClient'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}))
jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))
jest.mock('@/app/components/layout/FloatingActionButton', () => ({
  __esModule: true,
  default: () => null,
}))

describe('FundingRatesClient on a phone (#696)', () => {
  it('wraps the table in the phone-aware scroller with a swipe hint', () => {
    const { container } = render(
      <FundingRatesClient
        rates={[
          {
            platform: 'binance',
            symbol: 'BTCUSDT',
            funding_rate: 0.0001,
            funding_time: new Date().toISOString(),
          },
        ]}
      />
    )
    const scroller = container.querySelector('.fr-table-scroll') as HTMLElement
    expect(scroller).not.toBeNull()
    expect(scroller.style.overflowX).toBe('auto')
    expect(scroller.querySelector('table.fr-table')).not.toBeNull()
    expect(scroller.querySelector('.table-swipe-hint')).toHaveTextContent('tableSwipeHint')

    const css = readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf8')
    expect(css).toMatch(/\.fr-table th,\s*\.fr-table td \{\s*padding: 10px 8px !important;/)
  })
})
