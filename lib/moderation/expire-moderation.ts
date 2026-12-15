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
 *      drop every id that has a `perm_ban` strike in `user_strikes`, then
 *      clear `banned_at`, `banned_reason`, `banned_by`, `ban_expires_at` and
 *      the legacy `is_banned` flag on the remaining ids only. A permanent ban
 *      written today has `ban_expires_at = NULL` and never matches; the strike
 *      check covers legacy permanent bans that kept a stale past expiry (the
 *      old perm-ban writers did not clear it, e.g. temp_ban -> perm_ban
 *      escalation). An escalation racing this run sets `ban_expires_at = NULL`
 *      in its own transaction, so the UPDATE's repeated expiry predicate
 *      leaves it alone.
 *   2. group mutes: read up to `batchSize` members whose `muted_until` has
 *      passed, then clear the mute columns for those users where the mute
 *      has passed.
 * `user_strikes` is history (the report queue counts it to escalate) and is
 * only read, never modified; the profile row is the state.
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

// Candidate ids go into `.in()` filters in the request URL; 100 uuids keep
// it far below proxy URL limits (HTTP 414).
export const MODERATION_EXPIRY_BATCH = 100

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
  const candidateIds = (banCandidates ?? []).map((row) => row.id)
  let banIds: string[] = []
  if (candidateIds.length > 0) {
    // A perm_ban strike means the ban is permanent whatever ban_expires_at
    // says: never lift it here.
    const { data: permStrikes, error: strikeReadError } = await supabase
      .from('user_strikes')
      .select('user_id')
      .eq('strike_type', 'perm_ban')
      .in('user_id', candidateIds)
    if (strikeReadError) fail('perm-ban strike read', strikeReadError.message)
    const permBanned = new Set((permStrikes ?? []).map((row) => row.user_id))
    banIds = candidateIds.filter((id) => !permBanned.has(id))
    const skipped = candidateIds.length - banIds.length
    if (skipped > 0) {
      log.info(
        `[moderation-expiry] kept ${skipped} permanent ban(s) with a stale past ban_expires_at`
      )
      // Skipped rows keep their old expiry and sort first, so a full batch of
      // them would starve real expired bans. Surface it instead of looping.
      if (banIds.length === 0 && candidateIds.length >= batchSize) {
        log.error(
          `[moderation-expiry] all ${skipped} candidate(s) are permanent bans with a stale ban_expires_at; expired temporary bans behind them are not reached`
        )
      }
    }
  }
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
