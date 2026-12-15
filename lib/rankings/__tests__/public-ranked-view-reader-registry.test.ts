/**
 * @jest-environment node
 *
 * Every reader of `public_ranked_leaderboard` is registered with the kind of
 * row set it takes (ledger R-02, #1261). A new reader that is not registered,
 * or a registered reader that stops taking its row set from the shared
 * predicates of lib/rankings/public-cohort.ts, fails here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

type ReaderKind =
  /** Shared list cohort (score > 0, |ROI| bound, 48 h). */
  | 'list'
  /** One trader's own published rows, found by identity. */
  | 'lookup'
  /** Ranked, not idle: "traders with results". */
  | 'count'
  /** Ranked rows only; the list semantics are settled in step 2 of #1261. */
  | 'ranked-only'
  /** Not on the shared predicates yet; the entry says why. */
  | 'pending'

interface Reader {
  kinds: readonly ReaderKind[]
  /** For `pending`: what is different about this reader today. */
  note?: string
}

const MARKER: Record<Exclude<ReaderKind, 'pending'>, RegExp> = {
  list: /\b(?:publicListCohort|applyPublicCohortFilters)\(/,
  lookup: /\bpublicLookupRows\(/,
  count: /\bpublicCountCohort\(/,
  'ranked-only': /\brankedRowsOnly\(/,
}

const READERS: Record<string, Reader> = {
  // Lists
  'app/api/rankings/route.ts': { kinds: ['list'] },
  'app/api/traders/route.ts': { kinds: ['list'] },
  'app/api/traders/idle-count/route.ts': { kinds: ['list'] },
  'lib/data/trader/queries.ts': { kinds: ['list', 'lookup', 'ranked-only'] },
  'lib/rankings/public-cohort.ts': { kinds: ['list'] },
  'app/api/v3/route.ts': { kinds: ['ranked-only'] },
  'app/api/cron/auto-post-twitter/route.ts': { kinds: ['ranked-only'] },
  'app/api/sidebar/top-traders/route.ts': {
    kinds: ['pending'],
    note: 'own score floor (> 50) and outlier exclusion, no 48 h / ROI bound',
  },
  // Counts
  'app/(app)/exchange/[slug]/page.tsx': { kinds: ['count'] },
  'app/api/og/exchange/route.tsx': { kinds: ['count'] },
  'app/api/sitemap-xml/route.ts': { kinds: ['count'] },
  'lib/data/public-ranked-source-counts.ts': { kinds: ['count'] },
  'lib/data/trader/similar.ts': { kinds: ['count'] },
  // Lookups by identity
  'app/api/following/route.ts': { kinds: ['lookup'] },
  'app/api/traders/[handle]/badges/route.ts': { kinds: ['lookup'] },
  'app/api/watchlist/route.ts': { kinds: ['lookup'] },
  'lib/alerts/run-trader-alerts.ts': { kinds: ['lookup'] },
  'lib/data/linked-traders.ts': { kinds: ['lookup'] },
  'lib/data/trader/public-profile-ranking.ts': { kinds: ['lookup'] },
  'app/(app)/compare/layout.tsx': {
    kinds: ['pending'],
    note: 'identity lookup with no rank predicate; validated in code afterwards',
  },
  'app/(app)/share/rank/[trader_key]/page.tsx': {
    kinds: ['pending'],
    note: 'identity lookup with no rank predicate; validated in code afterwards',
  },
  'app/api/share/rank-card/route.tsx': {
    kinds: ['pending'],
    note: 'identity lookup with no rank predicate',
  },
  'app/api/badge/trader/[handle]/route.ts': {
    kinds: ['pending'],
    note: 'raw PostgREST query strings, identity lookup with no rank predicate',
  },
  'app/api/og/trader/route.tsx': {
    kinds: ['pending'],
    note: 'raw PostgREST query string, identity lookup with no rank predicate',
  },
  'lib/rankings/token-ranking-snapshot.ts': {
    kinds: ['pending'],
    note: 'profile enrichment by identity with no rank predicate',
  },
  // Not a row reader: asks only whether the season serves anything.
  'app/api/cron/compute-leaderboard-watchdog/route.ts': {
    kinds: ['pending'],
    note: 'presence probe (one id per season), no row is shown',
  },
}

const ROOT = process.cwd()
const READS_THE_VIEW =
  /\.from\(\s*(?:['"]public_ranked_leaderboard['"]|PUBLIC_RANKED_LEADERBOARD(?:\s+as\s+never)?)\s*\)|^\s*['"]public_ranked_leaderboard['"],\s*$/m

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (/\.(?:ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('public_ranked_leaderboard reader registry (R-02)', () => {
  const readers = ['app', 'lib', 'worker/src']
    .flatMap((dir) => sourceFiles(join(ROOT, dir)))
    .filter((path) => READS_THE_VIEW.test(readFileSync(path, 'utf8')))
    .map((path) => relative(ROOT, path))
    .sort()

  it('registers every file that reads the view, and nothing else', () => {
    expect(readers).toEqual(Object.keys(READERS).sort())
  })

  it.each(Object.entries(READERS))('%s takes its row set as registered', (path, reader) => {
    const text = readFileSync(join(ROOT, path), 'utf8')
    for (const kind of reader.kinds) {
      if (kind === 'pending') {
        expect(reader.note).toBeTruthy()
        continue
      }
      expect(text).toMatch(MARKER[kind])
    }
  })

  it('names only the view relation outside the shared module through a reader', () => {
    // A registered non-pending reader no longer restates the rank predicate.
    for (const [path, reader] of Object.entries(READERS)) {
      if (reader.kinds.includes('pending') || path === 'lib/rankings/public-cohort.ts') continue
      const text = readFileSync(join(ROOT, path), 'utf8')
      expect({
        path,
        restated: /\.not\(\s*(?:['"]rank['"]|LR\.rank)\s*,\s*['"]is['"]/.test(text),
      }).toEqual({ path, restated: false })
    }
  })
})
