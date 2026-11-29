/**
 * Profile crawl identity refresh (publishProfile).
 *
 * Kept in a dependency-free module so the exact production statement can be
 * executed against an isolated PostgreSQL 17 cluster
 * (`__tests__/profile-identity-update.pg17.sh`) without loading the worker DB
 * pool.
 *
 * Parameters: $1 trader id, $2 nickname, $3 avatar origin URL (either may be
 * NULL: a NULL keeps the stored value).
 *
 * The row is updated only when the crawl brings a nickname or avatar that
 * differs from the stored one. A Tier-A board publication upserts every
 * trader of its board inside one transaction that lasts up to a couple of
 * minutes (bybit_mt5: ~33,000 rows, 70-110 s), and it updates each of those
 * rows. The previous statement always matched (it also set last_seen_at), so
 * a profile crawl of a trader on that board waited for the whole
 * publication to commit: 41,923 calls, 558 s in total, up to 89.9 s for one
 * call (production pg_stat_statements, 2026-11-29). An unchanged identity
 * now matches no row, so PostgreSQL skips it without waiting for the row
 * lock. last_seen_at is no longer touched for an unchanged identity; the
 * board upsert still refreshes it for every trader it sees, and its only
 * reader (public.arena_resolve_trader) uses it to order the few rows that
 * match one handle.
 */
export const PROFILE_IDENTITY_UPDATE_SQL = `UPDATE arena.traders SET
           nickname = COALESCE($2, nickname),
           avatar_url_origin = COALESCE($3, avatar_url_origin),
           last_seen_at = now()
         WHERE id = $1
           AND (($2::text IS NOT NULL AND nickname IS DISTINCT FROM $2::text)
             OR ($3::text IS NOT NULL AND avatar_url_origin IS DISTINCT FROM $3::text))`
