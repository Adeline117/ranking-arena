/**
 * Notification types that belong to social features (posts, comments, groups,
 * user follows). While social is switched off they are left out of the
 * notification list (GET /api/notifications) and of the unread badge in the
 * top bar, so the badge never counts rows the list does not show.
 */
export const SOCIAL_NOTIFICATION_TYPES = [
  'post_reply',
  'new_follower',
  'group_update',
  'like',
  'reaction',
  'comment',
  'follow',
  'mention',
] as const

/** PostgREST `in` list for `.not('type', 'in', ...)`. */
export const SOCIAL_NOTIFICATION_TYPES_IN_FILTER = `(${SOCIAL_NOTIFICATION_TYPES.join(',')})`
