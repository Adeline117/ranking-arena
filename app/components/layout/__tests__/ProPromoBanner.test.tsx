import { renderToStaticMarkup } from 'react-dom/server'
import ProPromoBanner from '../ProPromoBanner'

jest.mock('@/lib/types/premium', () => ({ PRO_FREE_PROMO: true }))

describe('ProPromoBanner', () => {
  test('renders its localized document-flow slot before hydration', () => {
    const markup = renderToStaticMarkup(<ProPromoBanner />)

    expect(markup).toContain('id="pro-promo-banner"')
    expect(markup).toContain('data-pro-promo-lang="en"')
    expect(markup).toContain('data-pro-promo-lang="zh"')
    // 桌面与手机共用同一条文案,不再有长短两版(#695)。
    expect(markup).not.toContain('pro-promo-full')
    expect(markup).not.toContain('pro-promo-short')
    expect(markup).toContain('All features are free during beta')
    expect(markup).toContain('Beta 期间全部功能免费，无需付款')
    expect(markup).toContain('data-pro-promo-hidden')
    expect(markup).not.toContain('style.display')
    expect(markup).not.toContain('querySelectorAll')
  })

  test('dismiss button has one accessible name, not four languages concatenated', () => {
    const markup = renderToStaticMarkup(<ProPromoBanner />)
    const button = markup.match(
      /<button[^>]*id="pro-promo-banner-dismiss"[^>]*>([\s\S]*?)<\/button>/
    )
    expect(button).not.toBeNull()
    expect(button![0]).toMatch(/aria-label="[^"]+"/)
    expect(button![1]).not.toContain('sr-only')
    expect(button![1]).not.toContain('data-pro-promo-lang')
    // The pre-paint script swaps the label to the active language.
    expect(markup).toContain("attributeFilter:['lang']")
  })
})
