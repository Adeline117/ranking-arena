import { expect, test, type Locator, type Page, type Response } from '@playwright/test'
import { dismissOverlays } from './helpers'

function pageHealth(page: Page) {
  const pageErrors: string[] = []
  const hydrationErrors: string[] = []
  const failedAssets: string[] = []

  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /hydration|hydrating|did not match|minified react error #418/i.test(message.text())
    ) {
      hydrationErrors.push(message.text())
    }
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    let sameOrigin = false
    let responseUrl: URL
    try {
      responseUrl = new URL(response.url())
      sameOrigin = responseUrl.origin === new URL(page.url()).origin
    } catch {
      // Ignore responses observed before the first document URL is available.
      return
    }
    const isLocalVercelTelemetry =
      (responseUrl.hostname === 'localhost' || responseUrl.hostname === '127.0.0.1') &&
      (responseUrl.pathname === '/_vercel/insights/script.js' ||
        responseUrl.pathname === '/_vercel/speed-insights/script.js')
    if (isLocalVercelTelemetry) return
    const resourceType = response.request().resourceType()
    const isCriticalAsset =
      sameOrigin && (resourceType === 'script' || resourceType === 'stylesheet')
    const isExchangeLogo = sameOrigin && responseUrl.pathname.startsWith('/icons/exchanges/')
    if (isCriticalAsset || isExchangeLogo) {
      failedAssets.push(`${response.status()} ${responseUrl.pathname}`)
    }
  })

  return {
    assertHealthy: async () => {
      expect(pageErrors, 'uncaught page errors').toEqual([])
      expect(hydrationErrors, 'React hydration errors').toEqual([])
      expect(failedAssets, 'failed scripts, stylesheets, or exchange logos').toEqual([])
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
      expect(overflow, 'root page must not overflow horizontally').toBeLessThanOrEqual(1)
    },
  }
}

async function expectSuccessfulNavigation(response: Response | null) {
  expect(response, 'navigation must produce a document response').not.toBeNull()
  expect(response!.status()).toBeLessThan(400)
}

async function clickUntilAttribute(
  action: Locator,
  state: Locator,
  attribute: string,
  expected: string
) {
  // A Client Component's SSR control can become visible just before React
  // attaches its event handler under a busy browser. Retry the real user
  // action within a bounded window; a genuinely inert control still fails.
  await expect(async () => {
    await action.click()
    await expect(state).toHaveAttribute(attribute, expected, { timeout: 1_000 })
  }).toPass({ timeout: 10_000 })
}

test.describe('current rankings sub-pages', () => {
  test.describe.configure({ retries: 0 })
  test.use({ locale: 'de-DE', timezoneId: 'Pacific/Honolulu' })

  test('exchange rankings expose every timeframe, sortable rows, and working detail links', async ({
    page,
  }) => {
    const health = pageHealth(page)
    await expectSuccessfulNavigation(await page.goto('/rankings/exchanges'))
    await dismissOverlays(page)

    await expect(page.locator('h1')).toBeVisible()
    const tablist = page.getByRole('tablist')
    await expect(tablist).toBeVisible()

    const exchangeLinks = page.locator('table tbody a[href^="/exchange/"]')
    for (const timeframe of ['7D', '30D', '90D']) {
      const tab = tablist.getByRole('tab', { name: timeframe, exact: true })
      await clickUntilAttribute(tab, tab, 'aria-selected', 'true')
      await expect(exchangeLinks.first()).toBeVisible()
    }

    const firstSort = page.locator('table thead button').first()
    await expect(firstSort).toBeVisible()
    const sortHeader = firstSort.locator('xpath=..')
    await clickUntilAttribute(firstSort, sortHeader, 'aria-sort', 'ascending')
    const exchangeNamesAreSorted = await exchangeLinks.evaluateAll((links) => {
      const names = links.map((link) => link.textContent?.trim().toLowerCase() ?? '')
      return names.every((name, index) => index === 0 || names[index - 1].localeCompare(name) <= 0)
    })
    expect(exchangeNamesAreSorted, 'exchange rows must be sorted by name').toBe(true)

    const firstLogo = page.locator('table tbody img').first()
    await expect(firstLogo).toBeVisible()
    expect(
      await firstLogo.evaluate(
        (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
      ),
      'first exchange logo must decode to a non-empty image'
    ).toBe(true)

    const href = await exchangeLinks.first().getAttribute('href')
    expect(href).toMatch(/^\/exchange\/[a-z0-9-]+$/)
    await health.assertHealthy()
    await exchangeLinks.first().click()
    await expect(page).toHaveURL(
      new RegExp(`${href!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[/?#]|$)`)
    )
    await expect(page.locator('h1')).toBeVisible()
    await health.assertHealthy()
  })

  test('weekly rankings render real traders and an operative sortable table', async ({ page }) => {
    const health = pageHealth(page)
    await expectSuccessfulNavigation(await page.goto('/rankings/weekly'))
    await dismissOverlays(page)

    await expect(page.locator('h1')).toBeVisible()
    const traderLinks = page.locator('table tbody a[href^="/trader/"]')
    await expect(traderLinks.first()).toBeVisible()

    // Column 1 is the official rank (the default, already ascending — #821);
    // column 2 sorts by trader name.
    const sortButton = page.locator('table thead th').nth(1).locator('button')
    await expect(sortButton).toBeVisible()
    const sortHeader = sortButton.locator('xpath=..')
    await clickUntilAttribute(sortButton, sortHeader, 'aria-sort', 'ascending')
    const traderNamesAreSorted = await traderLinks.evaluateAll((links) => {
      const names = links.map(
        (link) => (link as HTMLElement).dataset.traderName?.toLowerCase() ?? ''
      )
      return names.every((name, index) => index === 0 || names[index - 1].localeCompare(name) <= 0)
    })
    expect(traderNamesAreSorted, 'weekly rows must be sorted by trader name').toBe(true)

    const visibleText = await page.locator('main').innerText()
    expect(visibleText).not.toMatch(/\b(?:NaN|undefined)\b/)
    await health.assertHealthy()
  })
})
