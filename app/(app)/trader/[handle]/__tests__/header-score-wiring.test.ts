import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// #799: the header and first-screen "Arena Score" card of a serving trader
// showed "—" because the header read only the legacy performance payload,
// which a serving profile never has. The published ranking rows
// (servingScores) must reach every header computation.
describe('serving header score wiring (#799)', () => {
  const source = readFileSync(
    join(process.cwd(), 'app/(app)/trader/[handle]/TraderProfileClient.tsx'),
    'utf8'
  )

  it('builds the header performance from servingScores for the server-resolved serving account', () => {
    expect(source).toMatch(
      /const headerPerformance =\s*exactPerformance \?\?\s*\(isServing && isPrimaryAccount && !override && !validatedActiveAccount\s*\? servingHeaderPerformance\(servingScores\)/
    )
  })

  it('feeds the header headline, period switch and supporting cards from it', () => {
    expect(source).toMatch(/resolveHeadline\(\{\s*performance: headerPerformance,/)
    expect(source).toMatch(
      /\{\s*performance: headerPerformance,\s*entries: headerFirstScreen\?\.entries,/
    )
    expect(source).toMatch(
      /headerSupportingMetrics\(selectedPeriod, \{\s*visible: visibleData,\s*performance: headerPerformance,/
    )
  })
})
