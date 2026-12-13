import type { NotificationType } from '@/lib/types/notification'

export const NOTIFICATION_PREFERENCE_FIELDS = [
  'notify_follow',
  'notify_like',
  'notify_comment',
  'notify_mention',
  'notify_message',
  'notify_trader_events',
] as const

export type NotificationPreferenceField = (typeof NOTIFICATION_PREFERENCE_FIELDS)[number]

export const EMAIL_DIGEST_VALUES = ['none', 'daily', 'weekly'] as const
export type EmailDigestValue = (typeof EMAIL_DIGEST_VALUES)[number]

export const NOTIFICATION_PREFERENCE_INITIAL_KEYS: Record<
  NotificationPreferenceField,
  | 'notifyFollow'
  | 'notifyLike'
  | 'notifyComment'
  | 'notifyMention'
  | 'notifyMessage'
  | 'notifyTraderEvents'
> = {
  notify_follow: 'notifyFollow',
  notify_like: 'notifyLike',
  notify_comment: 'notifyComment',
  notify_mention: 'notifyMention',
  notify_message: 'notifyMessage',
  notify_trader_events: 'notifyTraderEvents',
}

/**
 * Which user-facing switch governs each in-app notification type.
 *
 * Only types listed here can be turned off by the recipient. Everything else
 * (system, billing, group moderation, claims) is always delivered. The single
 * sender, `createNotificationDeduped`, reads this map; a new social
 * notification type must be added here or its switch will not apply.
 */
export const NOTIFICATION_TYPE_PREFERENCE_FIELD: Partial<
  Record<NotificationType, NotificationPreferenceField>
> = {
  follow: 'notify_follow',
  new_follower: 'notify_follow',
  like: 'notify_like',
  reaction: 'notify_like',
  comment: 'notify_comment',
  post_reply: 'notify_comment',
  mention: 'notify_mention',
  message: 'notify_message',
}

export function notificationPreferenceFieldForType(
  type: NotificationType
): NotificationPreferenceField | null {
  return NOTIFICATION_TYPE_PREFERENCE_FIELD[type] ?? null
}
