/**
 * Tier D open-positions snapshot (spec §2.3-D): top sources.positions_topn
 * traders per board, every 1-2h, subject to source-disclosed staleness —
 * Bitget shows non-copiers a 1h-delayed view, so rows are stamped
 * as_of = scraped_at − meta.positions_delay_hours (spec §5.7).
 * Snapshot semantics: each trader's open positions are fully replaced.
 */

import type { Job } from 'bullmq'
import { getIngestPool } from '@/lib/ingest/db'
import { getSourceBySlug } from '@/lib/ingest/sources'
import { getAdapter } from '@/lib/ingest/core/adapter'
import { supportsSourceSurface } from '@/lib/ingest/core/surface-capabilities'
import type { ParseCtx } from '@/lib/ingest/core/types'
import { getCircuit, openSession } from '@/lib/ingest/fetch/fetcher'
import { CircuitOpenError } from '@/lib/ingest/fetch/circuit'
import { isSourceDeclined } from '@/lib/ingest/fetch/source-declined'
import { writeRawObject } from '@/lib/ingest/raw'
import { markPositionsDeclined, publishPositions } from '@/lib/ingest/serving/publish'
import { parsePositionSnapshot } from '@/lib/ingest/core/position-snapshot'
import { NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS } from '@/lib/ingest/native-cohort'
import { getRegionQueue, INGEST_JOB, type TierJobData } from '../queues'
import { enqueueContinuation } from '../continuation-enqueue'
import { getConnection } from '../../connection'
import { closeCircuitCycle } from '../circuit-cycle'
import {
  assertSourceMatchesConsumedRegion,
  type ConsumedRegionContext,
} from '../consumed-region-context'

interface TargetTrader {
  id: number
  exchange_trader_id: string
  meta: Record<string, unknown> | null
}

/**
 * Top-ranked traders from the latest PASSED native snapshot of each timeframe,
 * bounded by the same max age as the native cohort (stale membership is not
 * a current top-N).
 * Join on snapshot_id ONLY — never on scraped_at equality (JS Date
 * round-trips truncate pg microseconds; see tier-b for the full story).
 */
async function getPositionTargets(sourceId: number, topN: number): Promise<TargetTrader[]> {
  const { rows } = await getIngestPool().query<TargetTrader>(
    `WITH latest AS (
       SELECT DISTINCT ON (timeframe) id AS snapshot_id
         FROM arena.leaderboard_snapshots
        WHERE source_id = $1 AND count_check_passed
          AND NOT is_derived
          AND scraped_at > now() - make_interval(secs => $3::int)
        ORDER BY timeframe, scraped_at DESC, id DESC
     )
     SELECT DISTINCT t.id, t.exchange_trader_id, t.meta
       FROM latest l
       JOIN arena.leaderboard_entries e ON e.snapshot_id = l.snapshot_id
       JOIN arena.traders t ON t.id = e.trader_id
      WHERE e.rank <= $2
        AND (t.meta->>'claimed') IS DISTINCT FROM 'true'`,
    [sourceId, topN, NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS]
  )
  return rows
}

/** Fisher–Yates — never crawl ranks 1→N in perfect order (spec §4). */
function shuffle<T>(arr: T[]): T[] {
  const out = [...arr]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export interface TierDResult {
  tradersCrawled: number
  positionsWritten: number
  errors: number
  /** Traders deferred to a continuation job by the wall-clock deadline. */
  remaining?: number
  /** Traders whose positions the source declined as not public (#843). */
  declined?: number
  /**
   * Traders left uncrawled because the source's circuit breaker opened during
   * the pass. Each would fail instantly without a request, so the pass stops
   * and the next scheduled cycle crawls them (#1630).
   */
  circuitSkipped?: number
}

/** Bound on continuation hops per pass (mirrors Tier-B's MAX_CONT_DEPTH). */
const MAX_TIER_D_CONT_DEPTH = 50
/** Must mirror the scheduler's Tier-D registration priority. */
const TIER_D_PRIORITY = 3

export async function processTierD(
  job: Job<TierJobData>,
  context: ConsumedRegionContext
): Promise<TierDResult> {
  const src = await getSourceBySlug(job.data.sourceSlug)
  assertSourceMatchesConsumedRegion(src, context)
  if (src.status !== 'active') return { tradersCrawled: 0, positionsWritten: 0, errors: 0 }

  const adapter = getAdapter(src.adapter_slug)
  if (!supportsSourceSurface(adapter, src, 'positions')) {
    return { tradersCrawled: 0, positionsWritten: 0, errors: 0 }
  }

  const contDepth = Number(job.data.contDepth ?? 0)
  const carried = job.data.tierDRemainingTraderIds
  const selected = await getPositionTargets(src.id, src.positions_topn)
  // A continuation crawls only what its predecessor left, still re-validated
  // against the current top-N (a trader that dropped out is not crawled).
  const targets = Array.isArray(carried)
    ? selected.filter((t) => carried.includes(t.id))
    : shuffle(selected)
  if (targets.length === 0) {
    console.log(`[tier-d] ${src.slug}: no passed snapshots yet — nothing to crawl`)
    return { tradersCrawled: 0, positionsWritten: 0, errors: 0 }
  }

  const delayHours = Number(src.meta.positions_delay_hours ?? 0) || 0
  // Deadline chunking (same rationale as Tier-B): a long positions pass must
  // yield its bulk slot instead of holding it for hours; the rest continues
  // in a re-enqueued job at the same priority.
  const deadlineMs = Math.max(60_000, Number(src.meta.tier_d_deadline_ms ?? 600_000))
  const deadlineAt = Date.now() + deadlineMs
  const remainingIds: number[] = []
  // Tier-D can run for hours on large position sets. Its own stable profile
  // prevents that session from holding Tier A's warm default profile hostage.
  const session = await openSession(src, {
    profileLaneKey: 'tier-d',
    profileSuffix: 'tier-d',
  })
  const result: TierDResult = { tradersCrawled: 0, positionsWritten: 0, errors: 0 }

  try {
    for (const [index, trader] of targets.entries()) {
      if (Date.now() >= deadlineAt) {
        remainingIds.push(...targets.slice(index).map((t) => t.id))
        break
      }
      try {
        const scrapedAt = new Date()
        const bundle = await adapter.getPositions(
          session,
          src,
          trader.exchange_trader_id,
          trader.meta
        )

        await writeRawObject({
          sourceId: src.id,
          sourceSlug: src.slug,
          jobType: 'tier_d',
          traderId: trader.id,
          timeframe: null,
          payload: bundle.pages,
        })

        const ctx: ParseCtx = {
          sourceSlug: src.slug,
          currency: src.currency,
          tfLabelMap: src.tf_label_map,
          scrapedAt: scrapedAt.toISOString(),
          meta: src.meta,
        }
        // Fail closed: a failed/blocked/malformed capture throws here and the
        // trader's previous snapshot stays (publishPositions DELETEs first).
        let positions: ReturnType<typeof parsePositionSnapshot>
        try {
          positions = parsePositionSnapshot(
            (raw, parseCtx) => adapter.parsePositions(raw, parseCtx),
            bundle.pages,
            ctx
          )
        } catch (parseErr) {
          // The fetch counted these pages as successes; an HTTP-200 business
          // error must still count toward the cycle failure rate. A trader who
          // hid their positions is a valid answer, not a parse failure.
          if (bundle.pages.length > 0 && !isSourceDeclined(parseErr)) {
            getCircuit(src.slug).recordParseFailure()
          }
          throw parseErr
        }

        // Source-disclosed staleness (spec §5.7): Bitget −1h.
        const asOf = new Date(scrapedAt.getTime() - delayHours * 3_600_000).toISOString()
        await publishPositions(src, trader.id, positions, asOf)

        result.tradersCrawled += 1
        result.positionsWritten += positions.length
      } catch (err) {
        if (isSourceDeclined(err)) {
          // A definite "not public" answer, not a failure: no error count (the
          // fetch layer already counted the request as answered). The stored
          // snapshot is kept, not deleted; the durable marker makes the
          // serving reader hide it until a later publish clears it (#843).
          try {
            await markPositionsDeclined(trader.id)
            result.declined = (result.declined ?? 0) + 1
          } catch (markErr) {
            result.errors += 1
            console.warn(
              `[tier-d] ${src.slug} trader ${trader.exchange_trader_id}: ` +
                'recording the not-public marker failed:',
              markErr instanceof Error ? markErr.message : markErr
            )
          }
          continue
        }
        if (err instanceof CircuitOpenError) {
          // No request was sent; every later trader would throw the same way
          // until the cooldown ends. Stop instead of logging one failure per
          // trader, and do not enqueue a continuation that would spin on the
          // open breaker. Stored snapshots are untouched.
          result.circuitSkipped = targets.length - index
          console.warn(`[tier-d] ${src.slug}: ${err.message}; stopping this pass`)
          break
        }
        result.errors += 1
        console.warn(
          `[tier-d] ${src.slug} trader ${trader.exchange_trader_id} failed:`,
          err instanceof Error ? err.message : err
        )
      }
    }
  } finally {
    await session.close()
    // Spec §4 per-cycle failure-rate alert (never throws).
    await closeCircuitCycle(src, 'D', { redis: getConnection })
  }

  if (remainingIds.length > 0) {
    result.remaining = remainingIds.length
    if (contDepth < MAX_TIER_D_CONT_DEPTH) {
      const nextDepth = contDepth + 1
      try {
        await enqueueContinuation(
          getRegionQueue(src.fetch_region),
          INGEST_JOB.TIER_D,
          {
            sourceSlug: src.slug,
            contDepth: nextDepth,
            tierDRemainingTraderIds: remainingIds,
          } satisfies TierJobData,
          {
            priority: TIER_D_PRIORITY,
            jobId: `tierd-cont-${src.slug}-${nextDepth}`,
            delay: 5_000,
            removeOnComplete: true,
            removeOnFail: { age: 3600 },
          }
        )
      } catch (err) {
        console.warn(
          `[tier-d] ${src.slug} continuation enqueue failed (next cadence covers it):`,
          err instanceof Error ? err.message : err
        )
      }
    } else {
      console.warn(
        `[tier-d] ${src.slug}: continuation depth ${contDepth} reached, ` +
          `${remainingIds.length} traders wait for the next cadence`
      )
    }
  }

  console.log(
    `[tier-d] ${src.slug}: ${result.tradersCrawled}/${targets.length} traders, ` +
      `${result.positionsWritten} open positions, ${result.errors} errors` +
      (result.declined ? `, ${result.declined} declined (not public)` : '') +
      (result.circuitSkipped ? `, ${result.circuitSkipped} skipped (circuit open)` : '') +
      (remainingIds.length > 0 ? `, ${remainingIds.length} deferred` : '')
  )
  return result
}
