/**
 * 管理员认证工具
 * 统一前端和后端的管理员验证逻辑
 */

import { SupabaseClient } from '@supabase/supabase-js'
import { getSupabaseAdmin } from '@/lib/supabase/server'
import { createLogger } from '@/lib/utils/logger'
import { isBanned } from '@/lib/moderation/ban-state'

const logger = createLogger('admin-auth')

// 管理员邮箱白名单（与前端 useAdminAuth 保持一致）
// 必须通过环境变量 ADMIN_EMAILS 配置，生产环境不能为空
const ADMIN_EMAILS: string[] = process.env.ADMIN_EMAILS
  ? process.env.ADMIN_EMAILS.split(',')
      .map((e) => e.trim())
      .filter((e) => e.length > 0)
  : [] // 安全默认值：空数组，不允许任何未配置的管理员

// SECURITY: Warn if no admin emails configured in production
if (ADMIN_EMAILS.length === 0 && process.env.NODE_ENV === 'production') {
  logger.warn('[SECURITY] ADMIN_EMAILS not configured — no admin access available')
}

export { getSupabaseAdmin }

/**
 * 验证管理员身份
 * 支持两种方式：
 * 1. 邮箱在白名单中
 * 2. 数据库中 role === 'admin'
 */
export async function verifyAdmin(
  supabase: SupabaseClient,
  authHeader: string | null
): Promise<{ id: string; email: string } | null> {
  if (!authHeader?.startsWith('Bearer ')) {
    return null
  }

  const token = authHeader.slice(7)
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token)

  if (error || !user) {
    return null
  }

  // 方法1: 邮箱白名单（生产环境必须通过）
  const isAdminByEmail = user.email && ADMIN_EMAILS.includes(user.email)

  // 方法2: 数据库角色（仅 dev/staging 可作为备用）
  const { data: profile, error: profileError } = await supabase
    .from('user_profiles')
    .select('role, banned_at, is_banned, ban_expires_at, deleted_at')
    .eq('id', user.id)
    .maybeSingle()

  // Human admin JWTs remain subject to the same account lifecycle as every
  // other user. The profile lookup is deliberately uncached and fail-closed so
  // a new suspension takes effect immediately for privileged operations.
  if (profileError || !profile || isBanned(profile) || profile.deleted_at) {
    return null
  }

  const isAdminByRole = profile?.role === 'admin'

  // Production: email whitelist is mandatory
  if (process.env.NODE_ENV === 'production') {
    if (!isAdminByEmail) return null
  } else {
    // Dev/staging: allow either email or DB role
    if (!isAdminByEmail && !isAdminByRole) return null
  }

  return { id: user.id, email: user.email || '' }
}

/**
 * 验证管理员或版主身份
 * 允许 role='moderator' 或 role='admin' 的用户
 */
export async function verifyModeratorOrAdmin(
  supabase: SupabaseClient,
  authHeader: string | null
): Promise<{ id: string; email: string; role: 'admin' | 'moderator' } | null> {
  if (!authHeader?.startsWith('Bearer ')) {
    return null
  }

  const token = authHeader.slice(7)
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token)

  if (error || !user) {
    return null
  }

  // 方法1: 邮箱白名单 (admin only, 生产环境必须通过)
  const isAdminByEmail = user.email && ADMIN_EMAILS.includes(user.email)

  // 方法2: 数据库角色
  const { data: profile, error: profileError } = await supabase
    .from('user_profiles')
    .select('role, banned_at, is_banned, ban_expires_at, deleted_at')
    .eq('id', user.id)
    .maybeSingle()

  if (profileError || !profile || isBanned(profile) || profile.deleted_at) {
    return null
  }

  const isAdminByRole = profile?.role === 'admin'
  const isModeratorByRole = profile?.role === 'moderator'

  // Production: admin requires email whitelist; moderator uses DB role
  if (process.env.NODE_ENV === 'production') {
    if (isAdminByEmail) {
      return { id: user.id, email: user.email || '', role: 'admin' }
    }
    if (isModeratorByRole) {
      return { id: user.id, email: user.email || '', role: 'moderator' }
    }
    return null
  }

  // Dev/staging: allow either email or DB role for admin
  if (isAdminByEmail || isAdminByRole) {
    return { id: user.id, email: user.email || '', role: 'admin' }
  }

  if (isModeratorByRole) {
    return { id: user.id, email: user.email || '', role: 'moderator' }
  }

  return null
}

/**
 * 检查用户是否是管理员或版主
 */
export function isModeratorOrAdmin(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'moderator'
}

/**
 * 获取管理员邮箱列表（用于调试）
 */
export function getAdminEmails(): string[] {
  return ADMIN_EMAILS
}
