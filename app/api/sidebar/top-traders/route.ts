/**
 * Top Traders API for sidebar widget
 * Cached via Redis to avoid direct Supabase calls from client
 */

import { NextResponse } from 'next/server'
import { withPublic } from '@/lib/api/middleware'
import { getOrSetWithLock } from '@/lib/cache'
import {
  isPublicRankingSourceAllowed,
  PUBLIC_RANKING_CACHE_WRITE_FENCE_KEY,
  PUBLIC_RANKING_REDIS_TAG,
  publicRankingCacheKey,
  sanitizePublicRankingPayload,
} from '@/lib/rankings/publication-policy'
import { applyRankBoardFilter, DEFAULT_RANK_BOARD } from '@/lib/rankings/rank-board'
import { attachAvatarMirrors } from '@/lib/data/avatar-mirrors'
import { publicListCohort } from '@/lib/rankings/public-cohort'

export const runtime = 'edge'

const SIDEBAR_PERIOD = '90D'
const SIDEBAR_LIMIT = 10
const PUBLIC_RANKED_SIDEBAR_COLUMNS =
  'source,source_trader_id,handle,avatar_url,roi,pnl,arena_score,rank,win_rate,max_drawdown,score_completeness,metrics_estimated,is_outlier,computed_at,season_id'

interface SidebarPublicRankedRow extends Record<string, unknown> {
  source: string
  source_trader_id: string
  rank: number
  arena_score: number
  roi: number
}

interface SidebarCacheValue {
  period: typeof SIDEBAR_PERIOD
  rows: unknown[]
}

interface SanitizedSidebarCohort {
  rows: SidebarPublicRankedRow[]
  integrityCompromised: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSidebarPublicRankedRow(row: unknown): row is SidebarPublicRankedRow {
  return (
    isRecord(row) &&
    typeof row.source === 'string' &&
    isPublicRankingSourceAllowed(row.source) &&
    typeof row.source_trader_id === 'string' &&
    row.source_trader_id.length > 0 &&
    typeof row.rank === 'number' &&
    Number.isSafeInteger(row.rank) &&
    row.rank > 0 &&
    typeof row.arena_score === 'number' &&
    Number.isFinite(row.arena_score) &&
    typeof row.roi === 'number' &&
    Number.isFinite(row.roi)
  )
}

function sanitizeSidebarCohort(value: unknown): SanitizedSidebarCohort {
  const envelope = isRecord(value) ? value : null
  const hasValidEnvelope = envelope?.period === SIDEBAR_PERIOD && Array.isArray(envelope?.rows)
  const rawRows: unknown[] = hasValidEnvelope && Array.isArray(envelope?.rows) ? envelope.rows : []
  const sanitized = sanitizePublicRankingPayload(
    { traders: rawRows, period: SIDEBAR_PERIOD },
    { expectedPeriod: SIDEBAR_PERIOD }
  ) as { traders?: unknown[] }
  const rows = Array.isArray(sanitized.traders)
    ? sanitized.traders.filter(isSidebarPublicRankedRow)
    : []

  return {
    rows,
    // Do not turn a malformed cached object or a filtered page into a shorter
    // leaderboard. The view makes this impossible for fresh reads; a mismatch
    // is cache/schema drift and must fail closed.
    integrityCompromised: !hasValidEnvelope || rows.length !== rawRows.length,
  }
}

function partialSidebarResponse() {
  return {
    traders: [],
    ranking_visibility: 'partial',
    ranking_visibility_reason: 'public_cohort_unverified',
    ranking_visibility_reasons: ['public_cohort_unverified'],
  }
}

export const GET = withPublic(
  async ({ supabase }) => {
    const cached = await getOrSetWithLock<SidebarCacheValue>(
      // v4: rows are the rank-ordered head (v3 held the arena_score-ordered
      // top 50 for exchange diversification). Complete view rows are retained
      // so cache hits re-run the same proof checks as fresh reads.
      publicRankingCacheKey('sidebar:top-traders:v5'),
      async () => {
        // The widget is "TOP 10": read the persisted-rank head in rank order.
        // The security-barrier view establishes row eligibility before every
        // request-derived predicate, ordering clause, or finite limit below.
        // LIST reader (lib/rankings/public-cohort.ts): the head of the same
        // cohort the homepage lists, on the dollar board (#728: two boards
        // each have a rank 1 and their scores are not comparable). The
        // widget's former private floor (score > 50, not an outlier) is gone:
        // it is the first ten ranks of the published board, whatever they are.
        const cohort = publicListCohort(
          supabase
            .from('public_ranked_leaderboard')
            .select(PUBLIC_RANKED_SIDEBAR_COLUMNS)
            .eq('season_id', SIDEBAR_PERIOD)
        )
        const { data: snapData, error: snapErr } = await applyRankBoardFilter(
          cohort,
          DEFAULT_RANK_BOARD
        )
          .order('rank', { ascending: true, nullsFirst: false })
          .limit(SIDEBAR_LIMIT)

        if (snapErr) {
          throw snapErr
        }
        return { period: SIDEBAR_PERIOD, rows: Array.isArray(snapData) ? snapData : [] }
      },
      {
        ttl: 300,
        lockTtl: 10,
        tags: [PUBLIC_RANKING_REDIS_TAG, `season:${SIDEBAR_PERIOD}`],
        skipMemory: true,
        writeFenceKey: PUBLIC_RANKING_CACHE_WRITE_FENCE_KEY,
      }
    )

    const cohort = sanitizeSidebarCohort(cached)
    if (cohort.integrityCompromised) {
      const response = NextResponse.json(partialSidebarResponse())
      response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate')
      return response
    }

    // Display in persisted-rank order. The former per-exchange diversification
    // promoted each exchange's best row ahead of the global order, so a "TOP 10"
    // read #1, #22, #2, #3… and could exceed the true top ten.
    const ordered = [...cohort.rows].sort(
      (left, right) => left.rank - right.rank || right.arena_score - left.arena_score
    )
    // Same saved-mirror lookup as the homepage leaderboard (#916), so a trader
    // whose origin image is unusable shows the same picture in both places.
    // Looked up after the cohort proof: mirrors are presentation only and the
    // helper returns the rows unchanged on any error.
    const head = await attachAvatarMirrors(
      supabase,
      ordered.slice(0, SIDEBAR_LIMIT).map((row) => ({
        source: row.source,
        id: row.source_trader_id,
        avatar_url_mirror: null as string | null,
        row,
      }))
    )
    const data = {
      traders: head.map(({ row, avatar_url_mirror }) => ({
        source: row.source,
        source_trader_id: row.source_trader_id,
        handle: typeof row.handle === 'string' && row.handle.length > 0 ? row.handle : null,
        avatar_url:
          typeof row.avatar_url === 'string' && row.avatar_url.length > 0 ? row.avatar_url : null,
        avatar_url_mirror: avatar_url_mirror || null,
        roi: row.roi,
        arena_score: row.arena_score,
        rank: row.rank,
      })),
    }

    const response = NextResponse.json(data)
    response.headers.set('Cache-Control', 'private, no-store, max-age=0, must-revalidate')
    return response
  },
  { name: 'sidebar-top-traders', rateLimit: 'read' }
)
