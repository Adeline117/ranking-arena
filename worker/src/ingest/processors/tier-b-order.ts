/** Fisher–Yates — never crawl ranks 1→N in perfect order (spec §4). */
export function shuffle<T>(arr: T[]): T[] {
  const out = [...arr]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * Crawl order of one Tier-B chunk: the trader whose marker is oldest first,
 * never-profiled traders before everyone, random among equals (#894).
 *
 * A uniformly random pick among the stale traders (stale = half a cadence)
 * gives a trader crawled 10 hours ago the same chance as one not crawled for
 * 47. When a cadence cannot cover the whole cohort, a steady share of it is
 * then always older than the 48 h the derived boards accept (btcc_futures
 * 2026-12-03: 73 of 300 older than 48 h, 7D/90D boards held at 76-84%
 * coverage since 11-19). Oldest first bounds the oldest age by cohort size /
 * throughput instead. A trader that keeps failing does not block the head:
 * after TIER_B_MAX_FAILED_ATTEMPTS its marker is written and it moves to the
 * back. The order is by marker age, never by rank (spec §4).
 */
export function oldestProfiledFirst<T extends { profile_cursor_updated_at?: string | null }>(
  traders: T[]
): T[] {
  const markerTime = (trader: T): number => {
    if (!trader.profile_cursor_updated_at) return Number.NEGATIVE_INFINITY
    const time = Date.parse(trader.profile_cursor_updated_at)
    return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
  }
  // Array.prototype.sort is stable: the shuffle decides the order of equals.
  return shuffle(traders).sort((left, right) => {
    const a = markerTime(left)
    const b = markerTime(right)
    return a === b ? 0 : a < b ? -1 : 1
  })
}
