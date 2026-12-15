/**
 * Account ban and group mute state (#955 D-09).
 *
 * `isBanned` matches the SQL-side active-account check used by RLS policies
 * and RPCs (including the Stripe entitlement functions):
 *
 *   banned_at IS NULL
 *   AND NOT (is_banned AND (ban_expires_at IS NULL OR ban_expires_at > now()))
 *
 * So a set `banned_at` is a ban, whatever `ban_expires_at` says. A temporary
 * ban (report escalation, 7 days) is lifted only when the worker's
 * `maint:moderation-expiry` job clears `banned_at` after `ban_expires_at`
 * has passed (within about an hour). That job is the single authority to
 * lift a ban: if TypeScript let a user back in at the expiry instant while
 * SQL still saw the ban, the two layers would disagree for up to an hour
 * (for example a checkout completed in that window would have its Pro side
 * effects marked superseded), and a stale past `ban_expires_at` left on a
 * legacy permanent ban would turn it into an expired one.
 *
 * Rules:
 *   - `banned_at` set => banned;
 *   - otherwise the legacy `is_banned` flag is a ban while `ban_expires_at` is
 *     NULL or later than `now` (same as SQL);
 *   - an unparseable `ban_expires_at` or `now` fails closed (still banned).
 *
 * Callers must select `ban_expires_at` alongside `banned_at`; the type makes
 * it required so a missing column cannot silently mean "permanent".
 *
 * Pure module: no server-only imports, safe in client components and the
 * ingest worker.
 */

export type BanStateFields = {
  banned_at: string | null
  ban_expires_at: string | null
  /** Legacy flag (NOT NULL, default false); honoured the same way SQL does. */
  is_banned?: boolean | null
}

export type MuteStateFields = {
  muted_until: string | null | undefined
}

function toMillis(now: number | Date): number {
  return now instanceof Date ? now.getTime() : now
}

export function isBanned(profile: BanStateFields, now: number | Date = Date.now()): boolean {
  if (profile.banned_at != null) return true
  if (profile.is_banned !== true) return false
  if (profile.ban_expires_at == null) return true

  const nowMs = toMillis(now)
  const expiresAt = Date.parse(profile.ban_expires_at)
  if (!Number.isFinite(nowMs) || !Number.isFinite(expiresAt)) return true
  return expiresAt > nowMs
}

export function isMuted(member: MuteStateFields, now: number | Date = Date.now()): boolean {
  if (member.muted_until == null) return false

  const nowMs = toMillis(now)
  const mutedUntil = Date.parse(member.muted_until)
  if (!Number.isFinite(nowMs) || !Number.isFinite(mutedUntil)) return true
  return mutedUntil > nowMs
}
