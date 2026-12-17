import { formatDisplayName } from '@/app/components/ranking/utils'
import { traderCanonicalPath } from '@/lib/seo/trader-url'

export type FollowIdentityItem = {
  id: string
  identity_key?: string
  type: 'trader' | 'user'
  source?: string | null
  platform?: string
  handle: string
}

/** Stable UI identity for loading state, React keys, and optimistic mutations. */
export function followItemIdentity(item: FollowIdentityItem): string {
  if (item.identity_key) return item.identity_key
  if (item.type === 'user') return `user:${item.id}`
  return item.source == null
    ? `trader:legacy-null:${item.id}`
    : `trader:source:${item.source}:${item.id}`
}

export function removeFollowItemByIdentity<T extends FollowIdentityItem>(
  items: T[],
  target: FollowIdentityItem
): T[] {
  const targetIdentity = followItemIdentity(target)
  return items.filter((item) => followItemIdentity(item) !== targetIdentity)
}

/**
 * Undo one optimistic removal against the current list: put the item back at
 * the index it had, unless the list already holds it again (a refetch landed
 * while the request was in flight).
 */
export function restoreFollowItem<T extends FollowIdentityItem>(
  items: T[],
  item: T,
  index: number
): T[] {
  const identity = followItemIdentity(item)
  if (items.some((existing) => followItemIdentity(existing) === identity)) return items
  const at = Math.min(Math.max(index, 0), items.length)
  return [...items.slice(0, at), item, ...items.slice(at)]
}

export function followItemHref(item: FollowIdentityItem): string | null {
  if (item.type === 'user') return `/u/${encodeURIComponent(item.handle)}`
  if (!item.platform) return null
  // By id, not handle (#1323): a handle is not unique and may not resolve.
  return traderCanonicalPath({ sourceTraderId: item.id, source: item.platform })
}

/** A followed trader reads as the rankings show it; an Arena user keeps their handle (#1520). */
export function followItemName(item: FollowIdentityItem): string {
  if (item.type === 'user') return item.handle
  return formatDisplayName(item.handle || item.id, item.source ?? undefined, item.id)
}

/**
 * #1552: search what the row shows. A masked exchange name ("ama***@gmail.com")
 * is never shown, so it must not be searchable either; the trader id is.
 */
export function followItemMatches(item: FollowIdentityItem, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const haystacks = [followItemName(item)]
  if (item.handle && !item.handle.includes('*')) haystacks.push(item.handle)
  if (item.type === 'trader') haystacks.push(item.id)
  return haystacks.some((h) => h.toLowerCase().includes(q))
}
