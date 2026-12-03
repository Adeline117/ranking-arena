import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures'

/**
 * The trader profile's server-rendered summary (TraderServerSummary) exists so
 * that a crawler, which runs no script and cannot call /api/*, still receives
 * the trader's numbers and links to other traders. These tests read the raw
 * response the way a crawler does, then check that after hydration the block
 * gives way to the client profile (#825) and capture the page for visual
 * review when run locally (CI may not upload artifacts from a pull request,
 * so the screenshots stay on the machine that ran them).
 */
const PROFILE = '/trader/e2e-shared?platform=binance_futures'
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
const SCREENSHOT_DIR = path.resolve(__dirname, '../../e2e-screenshots')

test.describe('trader profile server summary', () => {
  test('the raw HTML a crawler receives carries the numbers and trader links', async ({
    request,
    isMobile,
  }) => {
    test.skip(isMobile, 'a raw request does not depend on the viewport')
    const response = await request.get(PROFILE, { headers: { 'user-agent': GOOGLEBOT } })
    expect(response.status()).toBe(200)
    const html = await response.text()

    // Googlebot must get the canonical in <head>, pointing at the account URL.
    const head = html.slice(0, html.indexOf('</head>'))
    const canonical = head.match(/<link[^>]*rel="canonical"[^>]*>/)?.[0] ?? ''
    expect(canonical).toContain('/trader/e2e-shared?platform=binance_futures"')
    expect(head).not.toMatch(/<meta[^>]*name="robots"[^>]*noindex/)

    const start = html.indexOf('aria-labelledby="trader-summary-heading"')
    expect(start, 'summary section present in server HTML').toBeGreaterThan(-1)
    const summary = html.slice(start, html.indexOf('</section>', start))
    expect(summary).toContain('E2E Shared Trader')
    expect(summary).toContain('#31') // fixture rank
    expect(summary).toContain('+333.0%') // 90D ROI
    expect(summary).toContain('+200.0K USDT') // 90D PnL, verified currency (#802)
    // Similar traders are real anchors to canonical account URLs.
    expect(summary).toMatch(/<a href="\/trader\/e2e-90d-\d+\?platform=binance_futures"/)
  })

  // #825: after hydration the header, metric cards and similar-trader list
  // carry these values, so the server summary gives way instead of showing
  // every number a second time at the bottom of the page.
  for (const theme of ['dark', 'light'] as const) {
    test(`the summary gives way to the hydrated profile (${theme})`, async ({ page }, testInfo) => {
      await page.addInitScript((value) => localStorage.setItem('theme', value), theme)
      await page.goto(PROFILE)
      // A client-rendered number proves the page hydrated before we look.
      await expect(page.getByRole('button', { name: '90D period' })).toBeVisible()

      await expect(page.getByRole('region', { name: 'At a glance' })).toHaveCount(0)
      // The values stay on the page once: in the first-screen metric cards
      // (#847: the performance card below no longer repeats them).
      const cards = page.getByTestId('trader-headline-metrics')
      await expect(cards.locator('[data-metric="roi"]')).toContainText('+333.0%')
      // Same value and verified unit as the server summary, never "$".
      await expect(cards.locator('[data-metric="pnl"]')).toContainText('+200.0K USDT')
      const overview = page.getByRole('tabpanel', { name: 'Overview' })
      await expect(overview).not.toContainText('+333.0%')
      await expect(overview).not.toContainText('$200.0K')

      mkdirSync(SCREENSHOT_DIR, { recursive: true })
      const name = `trader-summary-${testInfo.project.name}-${theme}`
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}-viewport.png`) })
    })
  }

  test.describe('for a Chinese-language browser', () => {
    test.use({ locale: 'zh-CN' })

    // The server picks the summary language from Accept-Language while the rest
    // of the page switches after hydration; both must land on the same language.
    test('the server summary and the hydrated page use the same language', async ({
      page,
      request,
    }) => {
      const response = await request.get(PROFILE, { headers: { 'accept-language': 'zh-CN' } })
      const html = await response.text()
      const start = html.indexOf('id="trader-summary-heading"')
      expect(start, 'summary heading present in server HTML').toBeGreaterThan(-1)
      expect(html.slice(start, html.indexOf('</h2>', start))).toContain('概览')

      await page.goto(PROFILE)
      await expect(page.getByRole('tab', { name: '概览' })).toBeVisible()
    })
  })

  // The public ranking publishes some sources under an alias (`bybit`) while
  // the serving resolver returns the arena slug (`bybit_copytrade`). Whichever
  // name the URL uses, the page must read the ranking by the alias and declare
  // the alias URL — the one the sitemap and every ranking link use.
  for (const requested of ['bybit', 'bybit_copytrade']) {
    test(`an alias-source trader requested as ${requested} is ranked and canonical`, async ({
      request,
      isMobile,
    }) => {
      test.skip(isMobile, 'a raw request does not depend on the viewport')
      const response = await request.get(`/trader/e2e-alias?platform=${requested}`, {
        headers: { 'user-agent': GOOGLEBOT },
      })
      expect(response.status()).toBe(200)
      const html = await response.text()
      const head = html.slice(0, html.indexOf('</head>'))
      const canonical = head.match(/<link[^>]*rel="canonical"[^>]*>/)?.[0] ?? ''
      expect(canonical).toContain('/trader/e2e-alias?platform=bybit"')
      expect(head).not.toMatch(/<meta[^>]*name="robots"[^>]*noindex/)

      const start = html.indexOf('aria-labelledby="trader-summary-heading"')
      expect(start, 'summary section present in server HTML').toBeGreaterThan(-1)
      const summary = html.slice(start, html.indexOf('</section>', start))
      expect(summary).toContain('#33') // the alias row's public rank
      expect(summary).toContain('+140.0%') // its public 90D ROI, not the RPC's
      // Win rate and drawdown are the published ranking values (60 / 12). The
      // exchange's raw board row carries them as fractions (0.55 / 0.31), which
      // a percent formatter would print as 0.6% / 0.3%.
      const text = summary.replace(/<[^>]+>/g, ' ')
      expect(text).toContain('60.0%')
      expect(text).toContain('-12.0%')
      expect(text).not.toMatch(/(^|[^\d.])0\.[0-9]%/)
    })
  }

  test('the sitemap lists the alias-source trader under its public name', async ({
    request,
    isMobile,
  }) => {
    test.skip(isMobile, 'a raw request does not depend on the viewport')
    const shard = await request.get('/api/sitemap-xml?shard=1')
    expect(await shard.text()).toContain('/trader/e2e-alias?platform=bybit<')
  })
})
