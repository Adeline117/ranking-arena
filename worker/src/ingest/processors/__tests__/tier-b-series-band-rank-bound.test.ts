import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// #1097: every band query must bound the entry join by the band's upper rank,
// otherwise each tick reads every entry of the latest snapshots and evicts the
// scoring read's working set from the database cache.
describe('tier-b-series band queries', () => {
  const source = readFileSync(join(__dirname, '..', 'tier-b-series.ts'), 'utf8')

  it('bounds every leaderboard_entries join by backfillTopN ($3)', () => {
    const joins =
      source.match(/JOIN arena\.leaderboard_entries e ON e\.snapshot_id = l\.snapshot_id/g) ?? []
    const bounded =
      source.match(
        /JOIN arena\.leaderboard_entries e ON e\.snapshot_id = l\.snapshot_id\n\s*AND e\.rank <= \$3\n/g
      ) ?? []
    expect(joins.length).toBe(3)
    expect(bounded.length).toBe(joins.length)
  })

  it('passes backfillTopN as the third parameter of each band query', () => {
    const params = source.match(/\[sourceId, topN, backfillTopN[^\]]*\]/g) ?? []
    expect(params.length).toBe(3)
  })
})
