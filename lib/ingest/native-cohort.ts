/**
 * Deterministic native-board eligibility shared by Tier-B profile crawls and
 * derived-board publication. The cohort is the de-duplicated top-N membership
 * of each latest PASSED native snapshot declared by the source.
 */

import { getIngestPool } from './db'
import { nativeRankingTimeframes } from './sources'
import type { SourceRow } from './core/types'

type NativeTimeframe = 7 | 30 | 90

interface NativeSnapshotRow {
  snapshot_id: number
  timeframe: NativeTimeframe
  scraped_at: string
}

interface NativeMembershipRow {
  id: number
  exchange_trader_id: string
  meta: Record<string, unknown> | null
  timeframe: NativeTimeframe
  headline_roi: number | null
  board_row: Record<string, unknown> | null
  profile_cursor_updated_at: string | null
}

export interface NativeCohortTrader {
  id: number
  exchange_trader_id: string
  meta: Record<string, unknown> | null
  /** Native timeframe -> latest board headline ROI. */
  headline_rois: Record<string, number | null>
  /**
   * Native timeframe -> the trader's row (leaderboard_entries.raw) on that
   * board. Present only with `includeBoardRows`.
   */
  board_rows?: Record<string, Record<string, unknown> | null>
  /**
   * When the `profileCursor` marker of this trader was last written (ISO
   * text), null when the trader has no marker. Present only with
   * `profileCursor`; Tier-B crawls the oldest first (#894).
   */
  profile_cursor_updated_at?: string | null
}

export interface NativeCohortResult {
  traders: NativeCohortTrader[]
  nativeTimeframes: NativeTimeframe[]
  foundTimeframes: NativeTimeframe[]
  missingTimeframes: NativeTimeframe[]
  /** Native timeframe -> scrape time of the board the headline ROIs come from. */
  snapshotScrapedAt: Record<string, string>
  /**
   * Native timeframe -> id of the latest PASSED snapshot the membership is
   * bound to. Derived boards cite exactly these ids as their eligibility
   * cohort (arena.record_derived_leaderboard_evidence, #616).
   */
  snapshotIds: Record<string, number>
}

export interface NativeCohortOptions {
  /** Exclude owner-claimed traders whose first-party sync supersedes Tier-B. */
  excludeClaimed?: boolean
  /** Also return each window's board row (Tier-B routes profiles by it). */
  includeBoardRows?: boolean
  /** Return traders with no marker or a marker older than this cutoff. */
  profileCursor?: {
    kind: string
    stalerThan: Date
  }
}

type NativeCohortSource = Pick<SourceRow, 'id' | 'timeframes_native' | 'deep_profile_topn'>

/**
 * A "latest PASSED" snapshot older than this is not a current cohort. Without
 * a bound, a run of failed count-checks left Tier-B/D and derived boards
 * working (and derived boards publishing) from weeks-old membership. An aged
 * timeframe is reported as missing: derived boards keep their last good
 * publication, Tier-B crawls the remaining fresh boards only.
 */
export const NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS = 72 * 3600

function normalizedNativeTimeframes(src: NativeCohortSource): NativeTimeframe[] {
  return [...new Set(nativeRankingTimeframes(src))].sort((a, b) => a - b)
}

/**
 * Resolve snapshot IDs first, then bind membership to those immutable IDs.
 * This keeps both callers on the same cohort contract even if a newer crawl
 * publishes between the two queries.
 */
export async function getLatestPassedNativeCohort(
  src: NativeCohortSource,
  options: NativeCohortOptions = {}
): Promise<NativeCohortResult> {
  const nativeTimeframes = normalizedNativeTimeframes(src)
  if (nativeTimeframes.length === 0) {
    return {
      traders: [],
      nativeTimeframes,
      foundTimeframes: [],
      missingTimeframes: [],
      snapshotScrapedAt: {},
      snapshotIds: {},
    }
  }

  const { rows: snapshotRows } = await getIngestPool().query<NativeSnapshotRow>(
    `SELECT DISTINCT ON (timeframe) id AS snapshot_id, timeframe,
            scraped_at::text AS scraped_at
       FROM arena.leaderboard_snapshots
      WHERE source_id = $1
        AND timeframe = ANY($2::int[])
        AND count_check_passed
        AND NOT is_derived
        AND scraped_at > now() - make_interval(secs => $3::int)
      ORDER BY timeframe, scraped_at DESC, id DESC`,
    [src.id, nativeTimeframes, NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS]
  )

  const foundSet = new Set(snapshotRows.map((row) => row.timeframe))
  const foundTimeframes = nativeTimeframes.filter((timeframe) => foundSet.has(timeframe))
  const missingTimeframes = nativeTimeframes.filter((timeframe) => !foundSet.has(timeframe))
  const snapshotScrapedAt: Record<string, string> = {}
  const snapshotIds: Record<string, number> = {}
  for (const row of snapshotRows) {
    snapshotScrapedAt[String(row.timeframe)] = row.scraped_at
    snapshotIds[String(row.timeframe)] = Number(row.snapshot_id)
  }

  if (snapshotRows.length === 0) {
    return {
      traders: [],
      nativeTimeframes,
      foundTimeframes,
      missingTimeframes,
      snapshotScrapedAt,
      snapshotIds,
    }
  }

  const cursorKind = options.profileCursor?.kind ?? null
  const stalerThan = options.profileCursor?.stalerThan.toISOString() ?? null
  const { rows: membershipRows } = await getIngestPool().query<NativeMembershipRow>(
    `SELECT t.id, t.exchange_trader_id, t.meta, e.timeframe, e.headline_roi,
            CASE WHEN $6::boolean THEN e.raw END AS board_row,
            CASE WHEN $3::text IS NOT NULL THEN pc.updated_at::text END
              AS profile_cursor_updated_at
       FROM arena.leaderboard_entries e
       JOIN arena.traders t ON t.id = e.trader_id
       LEFT JOIN arena.ingest_cursors pc
              ON pc.trader_id = t.id AND pc.kind = $3::text
      WHERE e.snapshot_id = ANY($1::bigint[])
        AND e.rank <= $2
        AND ($4::boolean = false OR (t.meta->>'claimed') IS DISTINCT FROM 'true')
        AND ($3::text IS NULL OR pc.updated_at IS NULL OR pc.updated_at < $5::timestamptz)
      ORDER BY t.id, e.timeframe`,
    [
      snapshotRows.map((row) => row.snapshot_id),
      src.deep_profile_topn,
      cursorKind,
      options.excludeClaimed ?? false,
      stalerThan,
      options.includeBoardRows ?? false,
    ]
  )

  const tradersById = new Map<number, NativeCohortTrader>()
  for (const row of membershipRows) {
    const trader = tradersById.get(row.id) ?? {
      id: row.id,
      exchange_trader_id: row.exchange_trader_id,
      meta: row.meta,
      headline_rois: {},
      ...(options.includeBoardRows ? { board_rows: {} } : {}),
      ...(cursorKind !== null
        ? { profile_cursor_updated_at: row.profile_cursor_updated_at ?? null }
        : {}),
    }
    trader.headline_rois[String(row.timeframe)] = row.headline_roi
    if (trader.board_rows) trader.board_rows[String(row.timeframe)] = row.board_row
    tradersById.set(row.id, trader)
  }

  return {
    traders: [...tradersById.values()],
    nativeTimeframes,
    foundTimeframes,
    missingTimeframes,
    snapshotScrapedAt,
    snapshotIds,
  }
}
