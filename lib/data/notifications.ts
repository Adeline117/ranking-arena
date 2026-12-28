/**
 * 通知数据层
 *
 * 所有 API route 发送通知必须使用 sendNotification()。
 * 它强制 fire-and-forget + dedup，防止：
 * 1. 通知阻塞 API 响应
 * 2. 重复通知轰炸用户
 * 3. 通知失败影响主流程
 *
 * 仅 cron 批量通知可直接 insert（已有自己的 dedup 逻辑）。
 */

import { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'
import { notificationPreferenceFieldForType } from '@/lib/profile/notification-preferences'
import { fireAndForget } from '@/lib/utils/logger'
import type { NotificationType as PersistedNotificationType } from '@/lib/types/notification'
import {
  isVisibleNotificationType,
  SUPPRESSED_NOTIFICATION_TYPE,
} from '@/lib/notifications/ranking-change-fence'

export interface Notification {
  id: string
  user_id: string
  type: NotificationType
  title: string
  message: string
  link?: string
  read: boolean
  actor_id?: string
  reference_id?: string
  created_at: string
  // 关联信息
  actor_handle?: string
  actor_avatar_url?: string
}

export type NotificationType = PersistedNotificationType

export interface NotificationListOptions {
  limit?: number
  offset?: number
  unread_only?: boolean
}

// 数据库返回的通知行类型
interface _NotificationRow {
  id: string
  user_id: string
  type: NotificationType
  title: string
  message: string
  link?: string
  read: boolean
  actor_id?: string
  reference_id?: string
  created_at: string
}

interface _NotificationRpcRow extends _NotificationRow {
  actor_handle?: string | null
  actor_avatar_url?: string | null
  unread_count?: unknown
}

async function getVisibleUnreadNotificationCount(
  supabase: SupabaseClient,
  userId: string
): Promise<number> {
  const { count, error } = await supabase
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('read', false)
    .neq('type', SUPPRESSED_NOTIFICATION_TYPE)

  if (error) throw error
  return count || 0
}

/**
 * 获取用户通知列表 + 未读数（单次 RPC 调用，含 actor JOIN）
 */
// Postgres: "structure of query does not match function result type".
const RESULT_TYPE_DRIFT = '42804'

async function readNotificationsFromTable(
  supabase: SupabaseClient,
  userId: string,
  { limit, offset, unread_only }: Required<NotificationListOptions>
): Promise<{ notifications: Notification[]; unreadCount: number }> {
  let query = supabase
    .from('notifications')
    .select('id, user_id, type, title, message, link, read, actor_id, reference_id, created_at')
    .eq('user_id', userId)
    .neq('type', SUPPRESSED_NOTIFICATION_TYPE)
  if (unread_only) query = query.eq('read', false)
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)
  if (error) throw error

  const rows = ((data ?? []) as _NotificationRow[]).filter((row) =>
    isVisibleNotificationType(row.type)
  )
  const actorIds = [...new Set(rows.map((row) => row.actor_id).filter(Boolean))] as string[]
  const actors = new Map<string, { handle: string | null; avatar_url: string | null }>()
  if (actorIds.length > 0) {
    const { data: profiles, error: profileError } = await supabase
      .from('user_profiles')
      .select('id, handle, avatar_url')
      .in('id', actorIds)
    if (profileError) {
      logger.error('[notifications] actor profile lookup failed', {
        userId,
        error: profileError.message,
      })
    }
    for (const profile of (profiles ?? []) as Array<{
      id: string
      handle: string | null
      avatar_url: string | null
    }>) {
      actors.set(profile.id, profile)
    }
  }

  return {
    notifications: rows.map((row) => ({
      ...row,
      actor_handle: (row.actor_id && actors.get(row.actor_id)?.handle) || undefined,
      actor_avatar_url: (row.actor_id && actors.get(row.actor_id)?.avatar_url) || undefined,
    })),
    unreadCount: await getVisibleUnreadNotificationCount(supabase, userId),
  }
}

export async function getUserNotificationsWithCount(
  supabase: SupabaseClient,
  userId: string,
  options: NotificationListOptions = {}
): Promise<{ notifications: Notification[]; unreadCount: number }> {
  const { limit = 50, offset = 0, unread_only = false } = options

  const { data, error } = await supabase.rpc('get_user_notifications', {
    p_user_id: userId,
    p_limit: limit,
    p_offset: offset,
    p_unread_only: unread_only,
  })

  if (error) {
    if ((error as { code?: string }).code !== RESULT_TYPE_DRIFT) throw error
    // #1708: production's reader returns a column type its RETURNS TABLE does
    // not declare, so every inbox load failed. Read the table directly with the
    // same fence until the function is rebuilt.
    logger.error('[notifications] get_user_notifications result type drift, reading table', {
      userId,
      code: RESULT_TYPE_DRIFT,
      error: error.message,
    })
    return readNotificationsFromTable(supabase, userId, { limit, offset, unread_only })
  }

  if (!data || data.length === 0) {
    // Still need unread count even when no notifications on this page
    return {
      notifications: [],
      unreadCount: await getVisibleUnreadNotificationCount(supabase, userId),
    }
  }

  // The RPC is the authoritative pagination and count fence. Keep this
  // application-level check too, so a stale/misconfigured RPC can never replay
  // a stored ranking-change payload through a service client.
  const rows = data as _NotificationRpcRow[]
  const visibleRows = rows.filter((notification) => isVisibleNotificationType(notification.type))
  const unreadCount =
    visibleRows.length === data.length
      ? Number(data[0].unread_count) || 0
      : await getVisibleUnreadNotificationCount(supabase, userId)

  const notifications: Notification[] = visibleRows.map((n) => ({
    id: n.id,
    user_id: n.user_id,
    type: n.type,
    title: n.title,
    message: n.message,
    link: n.link,
    read: n.read,
    actor_id: n.actor_id,
    reference_id: n.reference_id,
    created_at: n.created_at,
    actor_handle: n.actor_handle || undefined,
    actor_avatar_url: n.actor_avatar_url || undefined,
  }))

  return { notifications, unreadCount }
}

/**
 * 获取未读通知数量
 */
export async function getUnreadNotificationCount(
  supabase: SupabaseClient,
  userId: string
): Promise<number> {
  // KEEP 'exact' — scoped to a single user via (user_id, read) index,
  // tiny row set per user, and the exact number is shown as the
  // notification badge (e.g. "3 unread").
  try {
    return await getVisibleUnreadNotificationCount(supabase, userId)
  } catch (error) {
    // A failed count must not read as a confident "0 unread" — the badge would
    // hide real notifications with no signal. Log so the failure is observable.
    logger.error('[notifications] getUnreadNotificationCount failed', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    })
    return 0
  }
}

/**
 * 标记通知为已读
 */
export async function markNotificationAsRead(
  supabase: SupabaseClient,
  notificationId: string,
  userId: string
): Promise<void> {
  const { error } = await supabase
    .from('notifications')
    .update({ read: true, read_at: new Date().toISOString() })
    .eq('id', notificationId)
    .eq('user_id', userId)

  if (error) {
    throw error
  }
}

/**
 * 统一通知入口 — 所有 API route 必须使用这个函数发送通知。
 * 强制 fire-and-forget + dedup，不阻塞响应，不影响主流程。
 *
 * @example
 * sendNotification(supabase, {
 *   user_id: targetUserId,
 *   type: 'comment',
 *   title: `${handle} commented on your post`,
 *   message: content.slice(0, 100),
 *   actor_id: currentUserId,
 *   link: `/post/${postId}`,
 *   reference_id: postId,
 * }, 'Comment notification')
 */
export function sendNotification(
  supabase: SupabaseClient,
  notification: {
    user_id: string
    type: NotificationType
    title: string
    message: string
    link?: string
    actor_id?: string
    reference_id?: string
    read?: boolean
  },
  context: string
): void {
  fireAndForget(createNotificationDeduped(supabase, notification), context)
}

/**
 * 批量通知入口 — fire-and-forget，每条独立 dedup。
 * 用于 @mentions 等一次通知多人的场景。
 */
export function sendNotifications(
  supabase: SupabaseClient,
  notifications: Array<{
    user_id: string
    type: NotificationType
    title: string
    message: string
    link?: string
    actor_id?: string
    reference_id?: string
    read?: boolean
  }>,
  context: string
): void {
  if (notifications.length === 0) return
  fireAndForget(
    Promise.all(notifications.map((n) => createNotificationDeduped(supabase, n))),
    context
  )
}

/**
 * 标记所有通知为已读
 */
export async function markAllNotificationsAsRead(
  supabase: SupabaseClient,
  userId: string
): Promise<void> {
  const { error } = await supabase
    .from('notifications')
    .update({ read: true, read_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('read', false)

  if (error) {
    logger.error('[notifications] 标记全部已读失败:', error)
    throw error
  }
}

/**
 * 创建通知（用于系统通知等）
 */
export async function createNotification(
  supabase: SupabaseClient,
  notification: {
    user_id: string
    type: NotificationType
    title: string
    message: string
    link?: string
    actor_id?: string
    reference_id?: string
  }
): Promise<Notification> {
  const { data, error } = await supabase
    .from('notifications')
    .insert(notification)
    .select()
    .single()

  if (error) {
    throw error
  }

  return data
}

/**
 * True only when the recipient has explicitly switched this type off.
 * Unset (null) means enabled. A failed read is logged and treated as enabled:
 * one bad lookup must not silently drop a notification.
 */
async function recipientHasDisabled(
  supabase: SupabaseClient,
  userId: string,
  type: NotificationType
): Promise<boolean> {
  const field = notificationPreferenceFieldForType(type)
  if (!field) return false

  const { data, error } = await supabase
    .from('user_profiles')
    .select(field)
    .eq('id', userId)
    .maybeSingle()

  if (error) {
    logger.error('[notifications] preference read failed; delivering anyway', {
      type,
      field,
      error: error.message,
    })
    return false
  }

  const row: Record<string, unknown> | null = data
  return row?.[field] === false
}

/**
 * 去重通知：同一 actor + type + reference 在 1 小时内不重复发送
 * 用于 like/comment/follow 等高频操作，防止通知轰炸
 */
export async function createNotificationDeduped(
  supabase: SupabaseClient,
  notification: {
    user_id: string
    type: NotificationType
    title: string
    message: string
    link?: string
    actor_id?: string
    reference_id?: string
    read?: boolean
  }
): Promise<void> {
  // Honour the recipient's settings switch for this notification type.
  if (await recipientHasDisabled(supabase, notification.user_id, notification.type)) {
    return
  }

  // Check for recent duplicate (same actor + type + reference within 1 hour)
  if (notification.actor_id && notification.reference_id) {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const { data: existing } = await supabase
      .from('notifications')
      .select('id')
      .eq('user_id', notification.user_id)
      .eq('type', notification.type)
      .eq('actor_id', notification.actor_id)
      .eq('reference_id', notification.reference_id)
      .gte('created_at', oneHourAgo)
      .limit(1)
      .maybeSingle()

    if (existing) {
      return // Duplicate within window — skip
    }
  }

  const { error } = await supabase.from('notifications').insert(notification)

  if (error) {
    logger.warn('[notifications] Deduped insert failed:', error.message)
  }
}

/**
 * 删除通知
 */
export async function deleteNotification(
  supabase: SupabaseClient,
  notificationId: string,
  userId: string
): Promise<void> {
  const { error } = await supabase
    .from('notifications')
    .delete()
    .eq('id', notificationId)
    .eq('user_id', userId)

  if (error) {
    logger.error('[notifications] 删除通知失败:', error)
    throw error
  }
}
