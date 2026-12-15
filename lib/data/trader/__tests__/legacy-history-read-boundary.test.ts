import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('legacy position-history read boundary', () => {
  it('keeps the unified detail query off the legacy relation', () => {
    const source = read('lib/data/trader/queries.ts')

    expect(source).not.toContain(".from('trader_position_history')")
    expect(source).toContain('const positionHistory: TraderPosition[] = []')
  })

  it('keeps the browser compatibility query module deleted', () => {
    // lib/data/trader-queries.ts (getTraderPositionHistory and the other
    // anon-key readers) had no runtime caller and was removed with #1258.
    expect(existsSync(join(process.cwd(), 'lib/data/trader-queries.ts'))).toBe(false)
  })

  it('does not bridge unproven history or coerce unknown values to zero', () => {
    const source = read('lib/data/trader/bridge.ts')

    expect(source).not.toContain('detail.positionHistory')
    expect(source).toContain('const positionHistory: never[] = []')
  })
})
