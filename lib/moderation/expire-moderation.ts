/**
 * Clear expired temporary bans and group mutes (#955 D-09).
 *
 * This job is the single authority that lifts an expired ban: `isBanned`
 * (./ban-state.ts) and the SQL-side checks (RLS policies, RPCs) both treat a
 * set `banned_at` as banned until it is cleared here, so TypeScript and SQL
 * never disagree about whether an account is active. Group mutes are read by
 * timestamp (`isMuted`) and only tidied here. The ingest worker's `maint:moderation-expiry` job is the
 * scheduled caller; the unscheduled /api/cron/expire-mutes route calls the
 * same function. No `server-only` imports — the Supabase client and logger
 * are injected so both runtimes (and unit tests) supply their own.
 *
 * Writes, each bounded and with the expiry predicate repeated in the UPDATE so
 * a row re-banned (or re-muted) in between is left alone:
 *   1. profiles: read up to `batchSize` ids whose `ban_expires_at` has passed,
 *      then clear `banned_at`, `banned_reason`, `banned_by`, `ban_expires_at`
 *      and the legacy `is_banned` flag on those ids only. A permanent ban has
 *      `ban_expires_at = NULL` and never matches.
 *   2. group mutes: read up to `batchSize` members whose `muted_until` has
 *      passed, then clear the mute columns for those users where the mute
 *      has passed.
 * `user_strikes` is history (the report queue counts it to escalate) and is
 * never modified. The old cron only read it; the profile row is the state.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/lib/supabase/database.types'

export interface ModerationExpiryLog {
  info(message: string, ...data: unknown[]): void
  error(message: string, ...data: unknown[]): void
}

export interface ModerationExpiryDeps {
  supabase: SupabaseClient<Database>
  log: ModerationExpiryLog
  now?: () => Date
  /** Rows read per step per run; the rest are picked up by the next run. */
  batchSize?: number
}

// A type alias (not an interface) so it stays assignable to withCron's
// `Record<string, unknown>`-shaped result.
export type ModerationExpiryResult = {
  /** Profiles unbanned plus group memberships unmuted by this run. */
  count: number
  unbannedUserIds: string[]
  mutesCleared: number
}

export const MODERATION_EXPIRY_BATCH = 500

export async function expireModerationState(
  deps: ModerationExpiryDeps
): Promise<ModerationExpiryResult> {
  const { supabase, log } = deps
  const nowIso = (deps.now?.() ?? new Date()).toISOString()
  const batchSize = deps.batchSize ?? MODERATION_EXPIRY_BATCH

  const fail = (step: string, message: string): never => {
    log.error(`[moderation-expiry] ${step} failed: ${message}`)
    throw new Error(`moderation expiry ${step} failed: ${message}`)
  }

  // 1. Expired temporary bans.
  const { data: banCandidates, error: banReadError } = await supabase
    .from('user_profiles')
    .select('id')
    .not('ban_expires_at', 'is', null)
    .lt('ban_expires_at', nowIso)
    .order('ban_expires_at', { ascending: true })
    .limit(batchSize)
  if (banReadError) fail('ban candidate read', banReadError.message)

  let unbannedUserIds: string[] = []
  const banIds = (banCandidates ?? []).map((row) => row.id)
  if (banIds.length > 0) {
    const { data: unbanned, error: unbanError } = await supabase
      .from('user_profiles')
      .update({
        banned_at: null,
        banned_reason: null,
        banned_by: null,
        ban_expires_at: null,
        is_banned: false,
      })
      .in('id', banIds)
      .not('ban_expires_at', 'is', null)
      .lt('ban_expires_at', nowIso)
      .select('id')
    if (unbanError) fail('ban expiry', unbanError.message)
    unbannedUserIds = (unbanned ?? []).map((row) => row.id)
    if (unbannedUserIds.length > 0) {
      log.info(`[moderation-expiry] lifted ${unbannedUserIds.length} expired temporary ban(s)`)
    }
  }

  // 2. Expired group mutes.
  const { data: muteCandidates, error: muteReadError } = await supabase
    .from('group_members')
    .select('user_id')
    .not('muted_until', 'is', null)
    .lt('muted_until', nowIso)
    .order('muted_until', { ascending: true })
    .limit(batchSize)
  if (muteReadError) fail('mute candidate read', muteReadError.message)

  let mutesCleared = 0
  const mutedUserIds = [...new Set((muteCandidates ?? []).map((row) => row.user_id))]
  if (mutedUserIds.length > 0) {
    const { data: unmuted, error: unmuteError } = await supabase
      .from('group_members')
      .update({ muted_until: null, mute_reason: null, muted_by: null })
      .in('user_id', mutedUserIds)
      .not('muted_until', 'is', null)
      .lt('muted_until', nowIso)
      .select('group_id')
    if (unmuteError) fail('mute expiry', unmuteError.message)
    mutesCleared = (unmuted ?? []).length
    if (mutesCleared > 0) {
      log.info(`[moderation-expiry] cleared ${mutesCleared} expired group mute(s)`)
    }
  }

  return {
    count: unbannedUserIds.length + mutesCleared,
    unbannedUserIds,
    mutesCleared,
  }
}
