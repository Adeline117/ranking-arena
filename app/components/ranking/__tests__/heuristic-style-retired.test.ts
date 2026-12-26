/**
 * #1621 (owner 12-19): Arena's old client-side heuristic trading styles are
 * retired from the leaderboard: no filter chips, no row badge, no column.
 * Styles on the board come only from exchange labels (unified categories).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['app/components/ranking', 'app/components/home']

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('heuristic trading style retired from the leaderboard', () => {
  const files = ROOTS.flatMap((root) => sourceFiles(join(process.cwd(), root)))

  it('scans the leaderboard components', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  it.each(files.map((f) => [f.replace(process.cwd() + '/', ''), f]))(
    '%s does not classify or label the heuristic style',
    (_name, file) => {
      const src = readFileSync(file, 'utf8')
      expect(src).not.toMatch(/lib\/utils\/trading-style['"]/)
      expect(src).not.toMatch(/\bclassifyStyle\b|\bgetStyleInfo\b|tradingStyleInfo/)
      expect(src).not.toMatch(/col-style\b/)
    }
  )
})
