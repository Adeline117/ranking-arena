import { renderToStaticMarkup } from 'react-dom/server'
import ProPromoBanner from '../ProPromoBanner'

jest.mock('@/lib/types/premium', () => ({ PRO_FREE_PROMO: true }))

describe('ProPromoBanner', () => {
  test('renders its localized document-flow slot before hydration', () => {
    const markup = renderToStaticMarkup(<ProPromoBanner />)

    expect(markup).toContain('id="pro-promo-banner"')
    expect(markup).toContain('data-pro-promo-lang="en"')
    expect(markup).toContain('data-pro-promo-lang="zh"')
    expect(markup).toContain('class="pro-promo-full"')
    expect(markup).toContain('class="pro-promo-short"')
    expect(markup).toContain('Pro is free during beta')
    expect(markup).toContain('Beta 期间 Pro 功能免费')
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
