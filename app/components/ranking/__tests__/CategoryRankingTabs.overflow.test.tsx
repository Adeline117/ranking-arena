import { fireEvent, render, screen } from '@testing-library/react'
import CategoryRankingTabs from '../CategoryRankingTabs'
import { criticalCss } from '@/lib/performance/critical-css'

jest.mock('@/app/components/Providers/LanguageProvider', () => ({
  useLanguage: () => ({ language: 'zh', t: (key: string) => key }),
}))
jest.mock('@/app/components/ui/Toast', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}))

function setBox(el: HTMLElement, box: { scrollWidth: number; clientWidth: number }) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: box.scrollWidth })
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: box.clientWidth })
}

describe('CategoryRankingTabs on a narrow phone (#696)', () => {
  it('marks the clipped edge so the last tab fades instead of looking cut off', () => {
    render(<CategoryRankingTabs currentCategory="all" onCategoryChange={jest.fn()} isPro />)
    const list = screen.getByRole('tablist')
    expect(list).not.toHaveAttribute('data-fade-end')

    setBox(list, { scrollWidth: 320, clientWidth: 200 })
    fireEvent.scroll(list)
    expect(list).toHaveAttribute('data-fade-end')
    expect(list).not.toHaveAttribute('data-fade-start')

    list.scrollLeft = 120
    fireEvent.scroll(list)
    expect(list).toHaveAttribute('data-fade-start')
    expect(list).not.toHaveAttribute('data-fade-end')
  })

  it('tabs take their padding from a phone-overridable variable', () => {
    render(<CategoryRankingTabs currentCategory="all" onCategoryChange={jest.fn()} isPro />)
    expect(screen.getAllByRole('tab')[0].style.padding).toBe('var(--cat-tab-pad, 6px 12px)')
    expect(criticalCss).toContain('--cat-tab-pad:6px 8px')
    expect(criticalCss).toContain('.category-tabs[data-fade-end]')
  })
})
