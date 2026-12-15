/**
 * Account ban and group mute state, decided from timestamps (#955 D-09).
 *
 * A temporary ban (report escalation, 7 days) writes `banned_at` together with
 * `ban_expires_at`. Nothing has to clear `banned_at` for the ban to end: a
 * reader that goes through `isBanned` treats the account as active once
 * `ban_expires_at` has passed. The worker's `maint:moderation-expiry` job only
 * tidies the stored row (and with it the SQL-side checks, which still read
 * `banned_at IS NULL`).
 *
 * Rules:
 *   - banned when `banned_at` is set or the legacy `is_banned` flag is true,
 *     AND `ban_expires_at` is NULL (permanent) or later than `now`;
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
  const flagged = profile.banned_at != null || profile.is_banned === true
  if (!flagged) return false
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

/**
 * PostgREST `.or()` filter for rows that are NOT under an active
 * `banned_at` ban at `nowIso`. Rows only flagged by the legacy `is_banned`
 * column still need an `isBanned` post-filter.
 */
export function notBannedOrFilter(nowIso: string): string {
  return `banned_at.is.null,ban_expires_at.lte.${nowIso}`
}

/**
 * PostgREST `.or()` filter that, combined with `banned_at IS NOT NULL`,
 * matches rows under an active ban at `nowIso`.
 */
export function activeBanExpiryOrFilter(nowIso: string): string {
  return `ban_expires_at.is.null,ban_expires_at.gt.${nowIso}`
}
