import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..', '..')

/**
 * Files allowed to read `subscriptions.tier` themselves. Everything else asks
 * `resolveServerTier`, so a profile-only Pro grant, the legacy `elite` tier
 * and a failed lookup are treated the same way on every route.
 */
const ALLOWED = new Set([
  // The resolver itself.
  'lib/premium/resolve-server-tier.ts',
  // Returns the full subscription row (period, usage counters) to the client.
  'app/api/subscription/route.ts',
  // Checkout needs the Stripe ids and status alongside the tier.
  'app/api/stripe/create-checkout/route.ts',
  // Admin reporting over all rows, not a gate.
  'app/api/admin/pro-metrics/route.ts',
])

const TIER_READ = /\.from\('subscriptions'\)\s*\.select\(\s*['"`][^'"`]*\btier\b/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('server-side tier resolution', () => {
  it('reads subscriptions.tier only in the resolver and the listed exceptions', () => {
    // Server gates only. The client hooks keep a direct read as a fallback for
    // a failed /api/subscription call; merging them is tracked separately.
    const offenders = [
      ...sourceFiles(join(ROOT, 'app', 'api')),
      ...sourceFiles(join(ROOT, 'lib', 'api')),
      ...sourceFiles(join(ROOT, 'lib', 'premium')).filter((f) => !f.endsWith('hooks.tsx')),
    ]
      .filter((file) => TIER_READ.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(ROOT.length + 1))
      .filter((file) => !ALLOWED.has(file))
    expect(offenders).toEqual([])
  })
})
