import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ARENA_CONFIG, ARENA_V4_CONFIG } from '@/lib/utils/arena-score'

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

describe('public product fact wiring', () => {
  it('uses live/fallback product facts on About instead of static trader/exchange claims', () => {
    const about = source('app/(app)/(legal)/about/AboutPageClient.tsx')

    expect(about).toContain('useProductFacts()')
    expect(about).toContain('productFacts.rankedTraderCount')
    expect(about).toContain('productFacts.sourceBoardCount')
    expect(about).not.toContain("value: t('aboutStatTraders')")
  })

  it('keeps public methodology weights bound to the scoring implementation', () => {
    const methodology = source('app/(app)/methodology/MethodologyPageClient.tsx')

    expect(methodology).toContain('ARENA_V4_CONFIG.W.pnl.toFixed(2)')
    expect(methodology).toContain("ARENA_CONFIG.OVERALL_WEIGHTS['90D']")
    expect(ARENA_V4_CONFIG.W).toEqual({ pnl: 0.3, roi: 0.2, dd: 0.2, sharpe: 0.2, con: 0.1 })
    expect(ARENA_CONFIG.OVERALL_WEIGHTS).toEqual({ '90D': 0.7, '30D': 0.25, '7D': 0.05 })
  })

  it('uses the bounded health authority on Status without a second stale clock', () => {
    const status = source('app/(app)/status/page.tsx')

    expect(status).toContain("fetch('/api/health'")
    expect(status).toContain('STATUS_FETCH_TIMEOUT_MS = 12_000')
    expect(status).toContain('health?.checks.freshness?.details')
    expect(status).toContain('latestSuccessfulPublicationAt')
    expect(status).toContain('PRODUCT_FACTS.sourceRefreshHours')
    expect(status).not.toContain('leaderboardRefreshHours')
    expect(status).not.toContain('/api/platforms/health')
    expect(status).not.toContain('STALE_MS')
  })

  it('promises no fixed leaderboard recompute cadence in any locale or public metadata', () => {
    // A leaderboard cadence, not a raw-data fetch interval: CEX sources are
    // fetched every 2 or 5 hours (#1450) and the methodology page says so.
    const cadence =
      /(?:排行榜|榜单|排名|leaderboard|rankings?|リーダーボード|ランキング|리더보드|랭킹)[^。.\n]{0,20}(?:每\s*(?:两|2)\s*小时|两小时|every\s*(?:two|2)\s*hours?|two-hour|2\s*時間ごと|2\s*시간\s*(?:마다|단위))|两小时重算|recompute[ds]?\s+every|Two-Hour/i
    expect(cadence.test('Rankings updated every 2 hours')).toBe(true)
    expect(cadence.test('排名每 2 小时更新')).toBe(true)
    expect(cadence.test('CEX 数据：按来源约每 2 小时或每 5 小时抓取一次')).toBe(false)
    for (const path of [
      'lib/i18n/zh.ts',
      'lib/i18n/en.ts',
      'lib/i18n/ja.ts',
      'lib/i18n/ko.ts',
      'lib/i18n/zh-core.ts',
      'lib/i18n/en-core.ts',
      'lib/config/product-facts.ts',
      'app/page.tsx',
      'app/(app)/rankings/layout.tsx',
    ]) {
      expect([path, cadence.test(source(path))]).toEqual([path, false])
    }
    for (const path of [
      'app/(app)/pricing/PricingPageClient.tsx',
      'app/(app)/api-docs/page.tsx',
      'app/page.tsx',
    ]) {
      expect([path, source(path).includes('leaderboardRefresh')]).toEqual([path, false])
    }
  })
})
