/**
 * The one definition of "hot" for posts.
 *
 * It is computed from the live interaction counters (likes, comments, reposts
 * are maintained inside the database in the same transaction as the row
 * change), so it needs no scheduled refresh. The `posts.hot_score` column is
 * NOT an input: nothing writes it any more, so it is a frozen number.
 *
 * Reddit-style additive form: a log-scaled engagement term plus a linear
 * recency term. One decade (10x) of engagement is worth one day of recency.
 * Additive (not multiplicative) so old posts never underflow to zero and the
 * order stays total and stable.
 */

export interface HotRankInput {
  like_count?: number | null
  comment_count?: number | null
  repost_count?: number | null
  created_at?: string | null
}

const LIKE_WEIGHT = 3
const COMMENT_WEIGHT = 5
const REPOST_WEIGHT = 2

/** Seconds of freshness worth one decade (10x) of engagement. */
const HOT_DECAY_SECONDS = 86_400
/**
 * Fixed reference epoch so the time term stays a small, well-conditioned
 * float. Ordering is translation-invariant, so the exact value is irrelevant.
 */
const HOT_EPOCH_SECONDS = Date.UTC(2026, 0, 1) / 1000

function count(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Weighted live interactions. This is the number shown to users as "heat". */
export function postEngagement(post: HotRankInput): number {
  return (
    count(post.like_count) * LIKE_WEIGHT +
    count(post.comment_count) * COMMENT_WEIGHT +
    count(post.repost_count) * REPOST_WEIGHT
  )
}

/** Sort key for the hot feed. Higher ranks first. */
export function postHotRank(post: HotRankInput): number {
  const engagement = Math.log10(Math.max(postEngagement(post), 1))
  const createdMs = post.created_at ? Date.parse(post.created_at) : NaN
  const seconds = Number.isNaN(createdMs) ? 0 : createdMs / 1000 - HOT_EPOCH_SECONDS
  return engagement + seconds / HOT_DECAY_SECONDS
}

/**
 * How many recent posts a "hot" listing ranks. The pool is taken newest-first
 * and ranked in JS, so paging past it is not possible; every hot listing
 * shares this bound.
 */
export const HOT_CANDIDATE_POOL_SIZE = 300

/** A new array, hottest first. Ties keep their input order. */
export function sortByHotRank<T extends HotRankInput>(posts: readonly T[]): T[] {
  return posts
    .map((post, index) => ({ post, index, rank: postHotRank(post) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map((entry) => entry.post)
}
