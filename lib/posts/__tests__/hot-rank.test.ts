import { postEngagement, postHotRank, sortByHotRank } from '../hot-rank'

const DAY = 86_400_000
const t0 = Date.UTC(2026, 10, 1)
const at = (offsetMs: number) => new Date(t0 + offsetMs).toISOString()

describe('post hot rank', () => {
  it('weights comments over likes over reposts', () => {
    expect(postEngagement({ like_count: 1 })).toBe(3)
    expect(postEngagement({ comment_count: 1 })).toBe(5)
    expect(postEngagement({ repost_count: 1 })).toBe(2)
    expect(postEngagement({ like_count: 2, comment_count: 3, repost_count: 4 })).toBe(29)
  })

  it('treats missing, negative and non-finite counts as zero', () => {
    expect(postEngagement({ like_count: null, comment_count: -5, repost_count: Number.NaN })).toBe(
      0
    )
    expect(postEngagement({})).toBe(0)
  })

  it('ranks a newer post above an older one with the same engagement', () => {
    const older = { like_count: 4, created_at: at(0) }
    const newer = { like_count: 4, created_at: at(DAY) }
    expect(postHotRank(newer)).toBeGreaterThan(postHotRank(older))
  })

  it('makes ten times the engagement worth one day of recency', () => {
    const quietToday = { like_count: 1, created_at: at(DAY) } // engagement 3
    const busyYesterday = { like_count: 10, created_at: at(0) } // engagement 30
    expect(postHotRank(busyYesterday)).toBeCloseTo(postHotRank(quietToday), 9)
  })

  it('lets a busy post outrank a slightly newer quiet one', () => {
    const busy = { like_count: 50, comment_count: 40, created_at: at(0) }
    const quiet = { like_count: 0, comment_count: 0, created_at: at(DAY / 2) }
    expect(sortByHotRank([quiet, busy])).toEqual([busy, quiet])
  })

  it('does not rank by a frozen hot_score field', () => {
    const stale = { hot_score: 9_999, like_count: 0, created_at: at(0) }
    const live = { hot_score: 0, like_count: 5, created_at: at(0) }
    expect(sortByHotRank([stale, live])).toEqual([live, stale])
  })

  it('keeps input order for ties and does not mutate its argument', () => {
    const a = { id: 'a', like_count: 1, created_at: at(0) }
    const b = { id: 'b', like_count: 1, created_at: at(0) }
    const input = [a, b]
    expect(sortByHotRank(input)).toEqual([a, b])
    expect(input).toEqual([a, b])
  })

  it('places a post with an unreadable date at the reference epoch instead of throwing', () => {
    expect(Number.isFinite(postHotRank({ like_count: 1, created_at: 'not a date' }))).toBe(true)
    expect(Number.isFinite(postHotRank({ like_count: 1, created_at: null }))).toBe(true)
  })
})
