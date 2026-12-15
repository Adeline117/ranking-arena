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
  /** The lookup predicate as a PostgREST query-string term. */
  | 'lookup-rest'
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
  'lookup-rest': /\$\{RANKED_ROWS_ONLY_REST_FILTER\}/,
}

const READERS: Record<string, Reader> = {
  // Lists: the shared cohort, on one rank board.
  'app/api/rankings/route.ts': { kinds: ['list'] },
  'app/api/traders/route.ts': { kinds: ['list'] },
  'app/api/traders/idle-count/route.ts': { kinds: ['list'] },
  'app/api/v3/route.ts': { kinds: ['list'] },
  'app/api/cron/auto-post-twitter/route.ts': { kinds: ['list'] },
  'app/api/sidebar/top-traders/route.ts': { kinds: ['list'] },
  'lib/data/trader/queries.ts': { kinds: ['list', 'lookup'] },
  'lib/rankings/public-cohort.ts': { kinds: ['list'] },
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
  'app/(app)/compare/layout.tsx': { kinds: ['lookup'] },
  'app/(app)/share/rank/[trader_key]/page.tsx': { kinds: ['lookup'] },
  'app/api/share/rank-card/route.tsx': { kinds: ['lookup'] },
  'lib/rankings/token-ranking-snapshot.ts': { kinds: ['lookup'] },
  // Lookups over raw PostgREST query strings (edge routes without the client).
  'app/api/badge/trader/[handle]/route.ts': { kinds: ['lookup-rest'] },
  'app/api/og/trader/route.tsx': { kinds: ['lookup-rest'] },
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
