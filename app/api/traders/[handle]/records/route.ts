/**
 * GET /api/traders/[handle]/records?kind=&source=&tf=&cursor=
 *
 * Heavy-tab records, lazy-fetched only when the user opens the tab
 * (spec §2.4-3). Keyset pagination via opaque cursors.
 *
 *   kind=positions|position_history|orders|transfers → RecordsPage
 *   kind=copiers → CopierAggregate ONLY (spec §6 PII rule: row access is
 *     blocked in SQL; this route never sees copier_label)
 *
 * Cold first pages bridge to the Tier-C queue with surface=kind; on
 * timeout the route answers 200 {cacheState:'pending'} — never 5xx.
 */

import { NextRequest, after } from 'next/server'
import { z } from 'zod'
import { withPublic } from '@/lib/api/middleware'
import { ApiError } from '@/lib/api/errors'
import { success as apiSuccess, withCache } from '@/lib/api/response'
import { resolveServingTrader } from '@/lib/data/serving/resolve'
import { isFresh, tfToInt } from '@/lib/data/serving/core'
import {
  getRecordsPage,
  getCopierAggregate,
  quarantinedRecordsPage,
  recordsPageFromTierC,
} from '@/lib/data/serving/records'
import { isSourceSurfaceQuarantined } from '@/lib/data/serving/surface-quarantine'
import { requestTierC } from '@/lib/data/serving/tier-c'
import { METRIC_AUTHORITY_NO_STORE_HEADERS } from '@/lib/data/serving/cache-policy'
import type { RecordsPage, ServingTimeframe } from '@/lib/data/serving/types'
import { decodeRouteParam } from '@/lib/utils/decode-route-param'

const handleSchema = z.string().min(1).max(255)
const kindSchema = z.enum(['positions', 'position_history', 'orders', 'transfers', 'copiers'])
const tfSchema = z.enum(['7', '30', '90', 'inception']).default('90')
const cursorSchema = z.string().max(200).optional()
const COPIER_FRESH_TTL_SECONDS = 6 * 3600

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle: rawHandle } = await params

  const handler = withPublic(
    async ({ supabase, request: req }) => {
      const parsedHandle = handleSchema.safeParse(rawHandle)
      if (!parsedHandle.success) throw ApiError.validation('Invalid handle parameter')
      const decodedHandle = decodeRouteParam(parsedHandle.data)

      const parsedKind = kindSchema.safeParse(req.nextUrl.searchParams.get('kind'))
      if (!parsedKind.success) throw ApiError.validation('Invalid kind parameter')
      const kind = parsedKind.data

      const parsedTf = tfSchema.safeParse(req.nextUrl.searchParams.get('tf') ?? undefined)
      if (!parsedTf.success) throw ApiError.validation('Invalid tf parameter')
      const tf: ServingTimeframe =
        parsedTf.data === 'inception' ? 'inception' : (Number(parsedTf.data) as 7 | 30 | 90)

      const parsedCursor = cursorSchema.safeParse(
        req.nextUrl.searchParams.get('cursor') ?? undefined
      )
      if (!parsedCursor.success) throw ApiError.validation('Invalid cursor parameter')
      const cursor = parsedCursor.data ?? null

      const source = req.nextUrl.searchParams.get('source') || undefined
      // stored=1 (transfers and copiers only): answer from what is already
      // published and never queue an on-demand fetch. The trader page uses it
      // to decide whether the Stats tab has anything to show, so a page view
      // alone does not start upstream work for these two kinds.
      const storedOnly =
        req.nextUrl.searchParams.get('stored') === '1' &&
        (kind === 'transfers' || kind === 'copiers')
      const resolved = await resolveServingTrader(supabase, { handle: decodedHandle, source })
      if (!resolved) throw ApiError.notFound('Trader not found')

      // ── copiers: AGGREGATE ONLY (spec §6) ──
      if (kind === 'copiers') {
        const aggregate = await getCopierAggregate(
          supabase,
          resolved.source,
          resolved.exchangeTraderId
        )
        if (aggregate) {
          const authorityAsOf = aggregate.provenance.sourceAsOf ?? aggregate.provenance.observedAt
          if (
            !storedOnly &&
            aggregate.depth !== 'none' &&
            !isFresh(authorityAsOf, COPIER_FRESH_TTL_SECONDS)
          ) {
            after(() =>
              requestTierC(
                {
                  sourceSlug: resolved.source,
                  fetchRegion: resolved.fetchRegion,
                  exchangeTraderId: resolved.exchangeTraderId,
                  timeframe: 0,
                  surface: 'copiers',
                },
                { fireAndForget: true }
              )
            )
          }
          return apiSuccess(aggregate, 200, METRIC_AUTHORITY_NO_STORE_HEADERS)
        }

        if (storedOnly) {
          return apiSuccess({ cacheState: 'absent' as const }, 200, { 'Cache-Control': 'no-store' })
        }

        // Copier data is a window-independent snapshot. Canonical timeframe=0
        // gives every 7/30/90/inception viewer one queue flight/result key.
        // The worker payload is only a readiness signal: never map or return it,
        // because individual copier rows are private. The public truth boundary
        // remains the strict aggregate RPC, re-read even after a bridge timeout.
        await requestTierC({
          sourceSlug: resolved.source,
          fetchRegion: resolved.fetchRegion,
          exchangeTraderId: resolved.exchangeTraderId,
          timeframe: 0,
          surface: 'copiers',
        })
        const refreshedAggregate = await getCopierAggregate(
          supabase,
          resolved.source,
          resolved.exchangeTraderId
        )
        if (refreshedAggregate) {
          return apiSuccess(refreshedAggregate, 200, METRIC_AUTHORITY_NO_STORE_HEADERS)
        }
        return apiSuccess({ cacheState: 'pending' as const }, 200, { 'Cache-Control': 'no-store' })
      }

      // A quarantined surface's rows, stored or fetched on demand, belong to
      // another account (#1637). Answer empty; never read them or bridge to
      // Tier-C. (The copier branch above gets the same answer from
      // getCopierAggregate, whose depth 'none' also skips its refresh.)
      if (isSourceSurfaceQuarantined(resolved.source, kind)) {
        return apiSuccess<RecordsPage>(quarantinedRecordsPage(resolved.source, kind), 200, {
          'Cache-Control': 'no-store',
        })
      }

      const isAppendOnlyHistory = kind !== 'positions'

      // ── row records: warm keyset page ──
      const page = await getRecordsPage(
        supabase,
        resolved.source,
        resolved.exchangeTraderId,
        kind,
        cursor
      )
      // The source declined this surface as not public (#843): the stored rows
      // are hidden by the RPC. That is the answer; do not bridge to Tier-C.
      if (page?.availability) {
        return withCache(apiSuccess<RecordsPage>(page), {
          maxAge: 30,
          staleWhileRevalidate: 120,
        })
      }

      // Cursor pages and non-empty first pages are warm truth for surfaces with
      // an active publication contract. position_history is intentionally
      // excluded until arena_records_page is receipt-bound; its current rows
      // are legacy typed projections and may only trigger a Tier-C preview.
      if (kind !== 'position_history' && page && (page.rows.length > 0 || cursor)) {
        return withCache(apiSuccess<RecordsPage>(page), {
          maxAge: 30,
          staleWhileRevalidate: 120,
        })
      }

      if (storedOnly) {
        const stored: RecordsPage = page ?? {
          rows: [],
          nextCursor: null,
          provenance: {
            source: resolved.source,
            sourceAsOf: null,
            observedAt: null,
            publishedAt: null,
          },
          cacheState: 'warm',
          completeness: { state: 'unknown', reason: 'history_evidence_not_bound' },
        }
        return apiSuccess<RecordsPage>(stored, 200, { 'Cache-Control': 'no-store' })
      }

      // Tier-C append-only history is a bounded, non-pageable preview. A stale
      // client may still send a legacy cursor; never turn that into a duplicate
      // first-page preview.
      const payload =
        isAppendOnlyHistory && cursor
          ? null
          : await requestTierC({
              sourceSlug: resolved.source,
              fetchRegion: resolved.fetchRegion,
              exchangeTraderId: resolved.exchangeTraderId,
              timeframe: tfToInt(tf),
              surface: kind,
            })
      if (payload) {
        const fetched = recordsPageFromTierC(resolved.source, kind, payload)
        if (fetched) {
          return apiSuccess<RecordsPage>(fetched, 200, { 'Cache-Control': 'no-store' })
        }
      }

      const pending: RecordsPage = {
        // Do not echo legacy warm history when the bounded preview is
        // unavailable. Only the Tier-C branch above may return history rows.
        rows: kind === 'position_history' ? [] : (page?.rows ?? []),
        nextCursor: null,
        provenance: page?.provenance ?? {
          source: resolved.source,
          sourceAsOf: null,
          observedAt: null,
          publishedAt: null,
        },
        cacheState: 'pending',
        ...(isAppendOnlyHistory
          ? {
              completeness: page?.completeness ?? {
                state: 'unknown' as const,
                reason: 'history_evidence_not_bound' as const,
              },
            }
          : {}),
      }
      return apiSuccess<RecordsPage>(pending, 200, { 'Cache-Control': 'no-store' })
    },
    { name: 'trader-records', rateLimit: 'public' }
  )

  return handler(request)
}
