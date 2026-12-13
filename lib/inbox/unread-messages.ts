/**
 * The one definition of "which unread direct messages count".
 *
 * A message counts when it was sent to the viewer, is unread, is not
 * soft-deleted, and is newer than the point where the viewer cleared or
 * deleted that conversation. The queries select the first three; this module
 * applies the last one, so the conversation list and the top-nav badge cannot
 * drift apart.
 */

export type UnreadMessageRow = {
  conversation_id: string
  created_at: string | null
}

export type ClearedMarkerRow = {
  conversation_id: string
  cleared_before: string | null
}

/** Returns a predicate: is `at` after the viewer's clear point for that conversation? */
export function afterClearPredicate(
  markers: readonly ClearedMarkerRow[]
): (conversationId: string, at: string | null) => boolean {
  const clearedAtByConversation = new Map<string, number>()
  for (const marker of markers) {
    if (marker.cleared_before) {
      clearedAtByConversation.set(marker.conversation_id, new Date(marker.cleared_before).getTime())
    }
  }
  return (conversationId, at) => {
    const clearedAt = clearedAtByConversation.get(conversationId)
    return clearedAt === undefined || (at !== null && new Date(at).getTime() > clearedAt)
  }
}

export function countUnreadByConversation(
  unreadRows: readonly UnreadMessageRow[],
  markers: readonly ClearedMarkerRow[]
): Map<string, number> {
  const isAfterClear = afterClearPredicate(markers)
  const counts = new Map<string, number>()
  for (const row of unreadRows) {
    if (!isAfterClear(row.conversation_id, row.created_at)) continue
    counts.set(row.conversation_id, (counts.get(row.conversation_id) ?? 0) + 1)
  }
  return counts
}

export function totalUnread(counts: ReadonlyMap<string, number>): number {
  let total = 0
  for (const count of counts.values()) total += count
  return total
}
