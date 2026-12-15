/**
 * Rolling-baseline count check (spec §5.1).
 *
 * expected = median(actual_count of the last 7 independent PASSING crawl
 * cycles); a cycle outside the allowed count envelope is marked
 * count_check_passed=false, entries are NOT published, and the last good
 * snapshot stays live. The hard-coded survey count (sources.expected_count)
 * is the day-one sanity floor only, used until 3 passing cycles exist.
 *
 * evaluateCount is pure; getCountBaseline does the DB read (worker-only).
 */

import { getIngestPool, type IngestQueryExecutor } from '../db'

export type CountBaselineQueryExecutor = IngestQueryExecutor

export interface CountVerdict {
  passed: boolean
  /** The baseline compared against (stored as snapshots.baseline_used). */
  baselineUsed: number | null
  deviationPct: number | null
}

/**
 * Small upstream boards grow in whole traders, so a strict percentage gate
 * becomes misleading: +3 is 50% at a baseline of 6, while +6 is 30% at 20.
 * Both shapes have been observed as complete, naturally expanding boards.
 *
 * This allowance is deliberately:
 * - limited to small baselines;
 * - growth-only (a short crawl is still judged by the strict drop threshold);
 * - bounded by an absolute OR relative growth ceiling.
 */
export const SMALL_BOARD_BASELINE_MAX = 25
export const SMALL_BOARD_GROWTH_ABSOLUTE_TOLERANCE = 3
export const SMALL_BOARD_GROWTH_RELATIVE_TOLERANCE_PCT = 30

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * Pure verdict given a baseline. baseline=null → pass (nothing to compare),
 * EXCEPT for an empty crawl: a snapshot with zero rows can never become the
 * latest PASSED board. Without this, a new source with expected_count=NULL
 * (and fewer than 3 passing cycles) would accept a 0-row crawl as "latest",
 * and every snapshot-direct reader would serve that source as empty.
 */
export function evaluateCount(
  actual: number,
  baseline: number | null,
  maxDeviationPct = 10
): CountVerdict {
  if (!Number.isFinite(actual) || actual <= 0) {
    return {
      passed: false,
      baselineUsed: baseline,
      deviationPct: baseline !== null && baseline > 0 ? 100 : null,
    }
  }
  if (baseline === null || baseline <= 0) {
    return { passed: true, baselineUsed: baseline, deviationPct: null }
  }
  const deviationPct = (Math.abs(actual - baseline) / baseline) * 100
  const growth = actual - baseline
  const smallBoardGrowth =
    baseline <= SMALL_BOARD_BASELINE_MAX &&
    growth > 0 &&
    (growth <= SMALL_BOARD_GROWTH_ABSOLUTE_TOLERANCE ||
      deviationPct <= SMALL_BOARD_GROWTH_RELATIVE_TOLERANCE_PCT)
  return {
    passed: deviationPct <= maxDeviationPct || smallBoardGrowth,
    baselineUsed: baseline,
    deviationPct,
  }
}

export interface CountBaseline {
  baseline: number | null
  /** true while we are still comparing against the stale survey number. */
  isBootstrap: boolean
  /** true when a SUSTAINED level-shift was adopted to break a deadlock. */
  shifted?: boolean
  /** true when the adopted downward shift was operator-acknowledged. */
  shiftAcknowledged?: boolean
  /**
   * true when the adopted downward shift was accepted WITHOUT an operator
   * acknowledgement because every crawl of the confirming quorum carries a
   * verified exhaustion proof (COUNT_POPULATION_PROOF_EXHAUSTED).
   */
  shiftProvenExhausted?: boolean
  /**
   * The shift (either direction) was adopted on the shorter quorum of
   * SHIFT_CONFIRM_CRAWLS_CORROBORATED crawls, each carrying a count the
   * exchange reported and the crawl matched. A downward one also sets
   * shiftProvenExhausted or shiftProvenReportedPopulation.
   */
  shiftCorroboratedQuorum?: boolean
  /**
   * true when the adopted downward shift was accepted WITHOUT an operator
   * acknowledgement because every crawl of the confirming quorum carries a
   * population proof and at least one of them is the exchange-reported total
   * (COUNT_POPULATION_PROOF_REPORTED_TOTAL) rather than exhaustion.
   */
  shiftProvenReportedPopulation?: boolean
  /**
   * The shift was adopted on SHIFT_CONFIRM_CRAWLS consecutive crawls that do
   * NOT agree with each other: each carries a count the exchange reported and
   * the crawl matched, and all lie beyond the tolerance on the same side of
   * the baseline. The board is moving; the adopted level is the current
   * crawl's count (#1183). A downward one also sets shiftProvenExhausted or
   * shiftProvenReportedPopulation.
   */
  shiftMovingBoard?: boolean
  /**
   * A sustained DOWNWARD shift was detected but NOT adopted: repeated
   * truncation must never silently become the new normal. The crawl is judged against the old baseline (and fails);
   * an operator confirms the new level by setting
   * arena.sources.meta.count_shift_ack.<timeframe> = <proposedBaseline>.
   */
  shiftPendingConfirmation?: { proposedBaseline: number; currentBaseline: number }
}

/** Consecutive consistent crawls required to ratify a level-shift. */
export const SHIFT_CONFIRM_CRAWLS = 3
/** Max spread among the confirming crawls for them to count as "consistent". */
export const SHIFT_MAX_SPREAD_PCT = 10
/**
 * Max age of a confirming crawl. The quorum asks whether the board SUSTAINS a
 * level now; an observation from months ago says nothing about that. Without
 * the bound a source that stopped for months (phemex_futures: last snapshots
 * 2026-08-16, next 2026-11-30) mixes its pre-outage crawls into the "recent"
 * quorum. Older observations simply drop out of the newest-N read (they are
 * older than every recent one, so no non-consecutive row is exposed) and the
 * quorum waits for fresh cycles. The slowest Tier-A cadence is 12h, so three
 * cycles fit with ample room for failed or retried ones.
 */
export const SHIFT_QUORUM_MAX_AGE_DAYS = 7

/**
 * Operator acknowledgement of a downward level-shift for (source, timeframe):
 * arena.sources.meta.count_shift_ack.<timeframe> = approved level (number).
 */
async function readShiftAcknowledgement(
  sourceId: number,
  timeframe: number,
  executor: CountBaselineQueryExecutor
): Promise<number | null> {
  const { rows } = await executor.query<{ ack: string | number | null }>(
    `SELECT CASE
              WHEN pg_catalog.jsonb_typeof(source_row.meta->'count_shift_ack'->($2::int)::text) = 'number'
              THEN (source_row.meta->'count_shift_ack'->>($2::int)::text)::numeric
            END AS ack
       FROM arena.sources AS source_row
      WHERE source_row.id = $1`,
    [sourceId, timeframe]
  )
  const ack = rows[0]?.ack
  if (ack === null || ack === undefined) return null
  const value = Number(ack)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Survey counts age (boards grow/shrink over months) — a 6-month-old
 * expected_count at ±10% would deadlock a drifted board out of ever
 * accumulating its 7 passing crawls. So the bootstrap fallback gets a
 * wider sanity tolerance; the strict ±10% only applies to the rolling
 * median of real recent crawls.
 */
export const BOOTSTRAP_DEVIATION_PCT = 30
export const ROLLING_DEVIATION_PCT = 10

export interface CountObservation {
  actualCount: number
  /**
   * Stable identity of one scheduled crawl cycle. BullMQ retries MUST reuse
   * this id; otherwise retries can impersonate independent confirmations.
   * null disables the sustained-shift escape hatch for this observation.
   */
  cycleId: string | null
  /**
   * Versioned producer contract for this count. A new generation starts from
   * expectedCount instead of inheriting incompatible historical observations.
   * null/omitted is the legacy generation.
   */
  baselineGeneration?: string | null
  /**
   * COUNT_POPULATION_PROOF_EXHAUSTED only when this crawl's acquisition
   * manifest proves the board exhausted, COUNT_POPULATION_PROOF_REPORTED_TOTAL
   * only when it proves the crawl read exactly the population the exchange
   * reported (see the constants). Anything else, including omission, is
   * "no proof".
   */
  populationProof?: CountPopulationProof | null
  /**
   * true only when populationProof is COUNT_POPULATION_PROOF_EXHAUSTED AND
   * the exhaustion proof was checked against the board total the exchange
   * itself reports on every page (COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY).
   * Anything else, including omission, is "not corroborated".
   */
  reportedTotalCorroborated?: boolean
}

/**
 * Snapshot meta key recording that the snapshot's count is the size of a
 * board proven complete, and by which proof (written by publish.ts on every such
 * snapshot, passing or not, so later crawls can see which members of their
 * confirming quorum were proven).
 */
export const COUNT_POPULATION_PROOF_META_KEY = 'count_population_proof'

/**
 * The only proof value. It is set when the crawl's attempt-bound acquisition
 * manifest carries an exhaustion completeness block
 * (`completeness_mode: 'exhausted'`, acquisition-exhaustion.ts) AND its
 * centrally derived assessment is complete/verified with verified capture
 * evidence and no caller or safety limit. That proof binds every source page,
 * shows the declared end signal ending exactly at the last page read, and
 * checks distinct row keys against the accepted rows; a lost page or a capped
 * cursor cannot satisfy it. Reported-total manifests, unknown or partial
 * populations, caller-limited and derived boards never get it.
 */
export const COUNT_POPULATION_PROOF_EXHAUSTED = 'exhausted' as const
/**
 * The second proof, for reported-total boards (the exchange states the board
 * size on every page: phemex data.total, kucoin totalNum). Set only when the
 * crawl's attempt-bound manifest has verified capture evidence, no caller or
 * safety limit, no exhaustion block, a centrally derived complete/verified
 * assessment, a population report CONSISTENT across every page, and that
 * reported value equals the accepted population AND the snapshot's row count,
 * with zero rejected and zero deduplicated rows (publish.ts).
 *
 * Why this excludes the deterministic truncation the ack gate exists for: a
 * lost page or a capped cursor leaves accepted < reported, so the assessment
 * is 'partial' (or the cap shows as a caller/safety limit) and there is no
 * proof. What remains is the exchange itself declaring a smaller board,
 * which is the board (fields the exchange provides are taken as true, never
 * second-guessed). A total that moves mid-crawl is 'conflicting', not proof.
 * Derived boards never get it.
 */
export const COUNT_POPULATION_PROOF_REPORTED_TOTAL = 'reported_population_verified' as const
export type CountPopulationProof =
  | typeof COUNT_POPULATION_PROOF_EXHAUSTED
  | typeof COUNT_POPULATION_PROOF_REPORTED_TOTAL

/**
 * The count of this crawl is a number the exchange reported and the crawl
 * matched: an exhausted capture whose reported total corroborates the rows
 * read (COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY), or the reported-population
 * proof. Exhaustion alone does not qualify: nothing outside the crawl states
 * how large the board is.
 */
function countPinnedByReportedTotal(
  proof: string | null | undefined,
  reportedTotalCorroborated: boolean | null | undefined
): boolean {
  return (
    proof === COUNT_POPULATION_PROOF_REPORTED_TOTAL ||
    (proof === COUNT_POPULATION_PROOF_EXHAUSTED && reportedTotalCorroborated === true)
  )
}

export function isCountPopulationProof(value: unknown): value is CountPopulationProof {
  return (
    value === COUNT_POPULATION_PROOF_EXHAUSTED || value === COUNT_POPULATION_PROOF_REPORTED_TOTAL
  )
}

/**
 * Snapshot meta key (value true) recording that the snapshot's exhaustion
 * proof is corroborated by the exchange's own board total: the manifest's
 * exhaustion block is of kind `reported_total_drift`, whose proof holds only
 * when the total reported on every page stays within the declared drift and
 * the last one matches the distinct rows read (acquisition-exhaustion.ts
 * boardVersionHolds). Written by publish.ts next to the proof, passing or not.
 *
 * Two independent facts then agree on the board size: the crawl read to the
 * declared end signal, and the exchange says the board has that many rows. A
 * lost page or a capped cursor breaks the second (rows read < total), so the
 * only remaining way for the count to be wrong is the exchange itself briefly
 * reporting a smaller board (#893).
 */
export const COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY = 'count_reported_total_corroborated'

/**
 * Crawls required to ratify a shift, upward or downward, when every one of
 * them carries a count the exchange reported and the crawl matched (exhausted
 * and corroborated by the reported total, see the key above, or the
 * reported-population proof): the current crawl plus the newest other
 * independent cycle. One is not enough: a board the exchange misreported for
 * a moment would be adopted and served until the next crawl. Two scheduled
 * cycles are normally one crawl interval apart (a manual or recovery kick can
 * bring them closer, as with the three-crawl quorum). These boards really move by
 * more than the tolerance about once a day, in both directions (mexc_futures
 * 7D 6659 -> 5943 -> 5600 -> 4877 -> 5704, 2026-12-01..04; gate_futures 7D
 * 1089 -> 772 -> 830); with three crawls each move served a stale snapshot
 * for about ten hours (#893, #938).
 */
export const SHIFT_CONFIRM_CRAWLS_CORROBORATED = 2

interface StoredCountObservation {
  actual_count: number
  cycle_id: string
  explicit_cycle: boolean
  /** Snapshot meta COUNT_POPULATION_PROOF_META_KEY (null when absent). */
  population_proof?: string | null
  /** Snapshot meta COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY is JSON true. */
  reported_total_corroborated?: boolean | null
  /** Passing-baseline reads only: level of the newest adopted shift, if any. */
  anchor_level?: string | number | null
}

/**
 * Snapshot meta key holding the level of a level-shift that was adopted and
 * passed (written by publish.ts). From that snapshot on, the rolling baseline
 * is computed only from passing cycles at or after it, and until three exist
 * the adopted level itself is the baseline. Without the anchor the median
 * stayed at the level the shift had just overturned: the next drift fell back
 * to it, and a real drop from the new level could even pass as an "upward"
 * shift relative to the old one, bypassing the operator acknowledgement every
 * downward shift requires (binance_web3_bsc 30D, 2026-11-26/27:
 * 237 -> 341 -> 293).
 */
export const COUNT_SHIFT_ADOPTED_META_KEY = 'count_shift_adopted'

/**
 * Newest adopted shift of ($1 source, $2 timeframe, $6 generation); empty
 * unless $4 (passing-baseline read). Used twice in one statement.
 */
const ADOPTED_SHIFT_ANCHOR_SQL = `
  SELECT anchor_row.id, anchor_row.scraped_at,
         (anchor_row.meta->>'${COUNT_SHIFT_ADOPTED_META_KEY}')::numeric AS level
    FROM arena.leaderboard_snapshots AS anchor_row
   WHERE $4::boolean
     AND anchor_row.source_id = $1
     AND anchor_row.timeframe = $2
     AND anchor_row.count_check_passed
     AND pg_catalog.jsonb_typeof(anchor_row.meta->'${COUNT_SHIFT_ADOPTED_META_KEY}') = 'number'
     AND (
       ($6::text IS NULL AND NULLIF(anchor_row.meta->>'count_baseline_generation', '') IS NULL)
       OR NULLIF(anchor_row.meta->>'count_baseline_generation', '') = $6
     )
   ORDER BY anchor_row.scraped_at DESC, anchor_row.id DESC
   LIMIT 1`

/**
 * Read the newest attempt from each independent observation cycle.
 *
 * Older snapshots predate cycle ids. Treat each legacy row as its own cycle
 * rather than collapsing unrelated history; all new Tier-A writes carry the
 * explicit id. The same de-duplication applies to the passing baseline and to
 * level-shift evidence, because a partly successful multi-window job is
 * retried as a whole. The level-shift evidence read (passedOnly=false) also
 * ignores observations older than SHIFT_QUORUM_MAX_AGE_DAYS.
 */
async function getRecentDistinctObservations(
  sourceId: number,
  timeframe: number,
  limit: number,
  options: {
    passedOnly: boolean
    excludeCycleId?: string
    baselineGeneration: string | null
  },
  queryExecutor: CountBaselineQueryExecutor
): Promise<StoredCountObservation[]> {
  // One row per observation, newest first; with none, a single row that
  // carries only the anchor level (dropped by observationsOf). No SQL
  // comments: fenced write statements refuse them.
  const { rows } = await queryExecutor.query<StoredCountObservation>(
    `WITH observations AS (
       SELECT id, actual_count, scraped_at,
              meta->>'${COUNT_POPULATION_PROOF_META_KEY}' AS population_proof,
              (meta->'${COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY}' = 'true'::jsonb)
                AS reported_total_corroborated,
              NULLIF(meta->>'observation_cycle_id', '') AS explicit_cycle_id,
              COALESCE(
                NULLIF(meta->>'observation_cycle_id', ''),
                'legacy:' || id::text
              ) AS cycle_id
         FROM arena.leaderboard_snapshots
        WHERE source_id = $1
          AND timeframe = $2
          AND ($4::boolean = false OR count_check_passed)
          AND ($4::boolean
               OR scraped_at >= statement_timestamp() - interval '${SHIFT_QUORUM_MAX_AGE_DAYS} days')
          AND NOT EXISTS (
            SELECT 1 FROM (${ADOPTED_SHIFT_ANCHOR_SQL}) AS anchor
             WHERE (arena.leaderboard_snapshots.scraped_at, arena.leaderboard_snapshots.id)
                   < (anchor.scraped_at, anchor.id)
          )
          AND (
            ($6::text IS NULL AND NULLIF(meta->>'count_baseline_generation', '') IS NULL)
            OR NULLIF(meta->>'count_baseline_generation', '') = $6
          )
     ),
     latest_per_cycle AS (
       SELECT DISTINCT ON (cycle_id)
              id, actual_count, scraped_at, cycle_id, explicit_cycle_id, population_proof,
              reported_total_corroborated
         FROM observations
        WHERE ($5::text IS NULL OR cycle_id <> $5)
        ORDER BY cycle_id, scraped_at DESC, id DESC
     )
     SELECT newest.actual_count, newest.cycle_id, newest.explicit_cycle,
            newest.population_proof, newest.reported_total_corroborated,
            anchor.level AS anchor_level
       FROM (SELECT 1) AS one
       LEFT JOIN (
         SELECT actual_count, cycle_id, scraped_at, id, population_proof,
                reported_total_corroborated,
                (explicit_cycle_id IS NOT NULL) AS explicit_cycle
           FROM latest_per_cycle
          ORDER BY scraped_at DESC, id DESC
          LIMIT $3
       ) AS newest ON true
       LEFT JOIN (${ADOPTED_SHIFT_ANCHOR_SQL}) AS anchor ON true
      ORDER BY newest.scraped_at DESC NULLS LAST, newest.id DESC NULLS LAST`,
    [
      sourceId,
      timeframe,
      limit,
      options.passedOnly,
      options.excludeCycleId ?? null,
      options.baselineGeneration,
    ]
  )
  return rows
}

/** Observations only: drops the anchor-only row of an empty result. */
function observationsOf(rows: StoredCountObservation[]): StoredCountObservation[] {
  return rows.filter((row) => row.cycle_id !== null && row.cycle_id !== undefined)
}

function positiveLevel(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  const level = Number(value)
  return Number.isFinite(level) && level > 0 ? Math.round(level) : null
}

/** Level of the newest adopted shift, carried on every row of the read. */
function adoptedShiftLevel(rows: StoredCountObservation[]): number | null {
  return positiveLevel(rows[0]?.anchor_level)
}

/**
 * Rolling median of up to the last 7 passing crawls for (source, TF).
 * With ≥3 passing crawls the median of real data replaces the survey
 * number; below that, expectedCount is the (loose) day-one sanity floor.
 */
export async function getCountBaseline(
  sourceId: number,
  timeframe: number,
  expectedCount: number | null,
  currentObservation: CountObservation,
  queryExecutor?: CountBaselineQueryExecutor
): Promise<CountBaseline> {
  // A publisher may provide its transaction client after taking the source
  // publication lock. Keeping every baseline/shift read on that executor
  // prevents a concurrent commit from changing the evidence mid-verdict.
  // Legacy callers retain the pool-backed behavior.
  const executor = queryExecutor ?? getIngestPool()
  const baselineGeneration = currentObservation.baselineGeneration?.trim() || null
  const passingRead = await getRecentDistinctObservations(
    sourceId,
    timeframe,
    7,
    {
      passedOnly: true,
      // A retry may revisit a window that already passed earlier in this same
      // multi-window job. That earlier attempt is not independent history and
      // must not help the current retry cross the 3-cycle rolling threshold.
      excludeCycleId: currentObservation.cycleId ?? undefined,
      baselineGeneration,
    },
    executor
  )

  // Current baseline: rolling median of real passing crawls once we have ≥3
  // (since the newest adopted shift, if any); else that adopted level; else
  // the (loose) day-one survey number.
  const rows = observationsOf(passingRead)
  const hasRolling = rows.length >= 3
  const rollingMedian = hasRolling ? median(rows.map((r) => r.actual_count)) : null
  const anchorLevel = hasRolling ? null : adoptedShiftLevel(passingRead)
  const baseline = hasRolling
    ? rollingMedian === null
      ? null
      : Math.round(rollingMedian)
    : anchorLevel !== null
      ? anchorLevel
      : expectedCount
  const isBootstrap = !hasRolling && anchorLevel === null

  // Deadlock escape hatch (applies to BOTH the rolling median AND the bootstrap
  // survey number): either can deadlock a source out of ever passing —
  //  - rolling: a board that grew/shrank >10% never enters a new passing crawl,
  //    so the median stays frozen at the pre-shift level (gate_futures: stuck at
  //    734 while the board sat at ~971).
  //  - bootstrap: a stale/wrong survey count permanently rejects a board that
  //    never matched it (xt_spot: expected 84 vs a real ~35 board, and per-TF
  //    sizes differ so no single expected_count fits — 7d/30d/90d each need
  //    their own real level).
  // Detect a SUSTAINED level from the CURRENT observation plus the previous
  // N-1 INDEPENDENT cycles. The current cycle id is excluded from history, so
  // BullMQ retries of the same scheduled job can never fill the confirmation
  // quorum. A one-off truncated crawl also cannot qualify.
  if (
    baseline !== null &&
    baseline > 0 &&
    currentObservation.cycleId !== null &&
    currentObservation.cycleId.length > 0
  ) {
    const recent = observationsOf(
      await getRecentDistinctObservations(
        sourceId,
        timeframe,
        SHIFT_CONFIRM_CRAWLS - 1,
        {
          passedOnly: false,
          excludeCycleId: currentObservation.cycleId,
          baselineGeneration,
        },
        executor
      )
    )
    // Shorter quorum (#893, #938): the current crawl and the newest other
    // independent cycle both carry a count the exchange itself reported and
    // the crawl matched (exhausted with a corroborating reported total, or
    // the reported-population proof), and agree on a level beyond the
    // tolerance in either direction. The newest cycle is the one the read
    // returns first, so no older observation can stand in for it; a retry of
    // this cycle is excluded from the read.
    const previous = recent[0]
    if (
      countPinnedByReportedTotal(
        currentObservation.populationProof,
        currentObservation.reportedTotalCorroborated
      ) &&
      previous !== undefined &&
      previous.explicit_cycle &&
      countPinnedByReportedTotal(previous.population_proof, previous.reported_total_corroborated)
    ) {
      const counts = [currentObservation.actualCount, previous.actual_count]
      const pairMedian = median(counts)
      if (pairMedian && pairMedian > 0) {
        const spreadPct = ((Math.max(...counts) - Math.min(...counts)) / pairMedian) * 100
        const tolerance = isBootstrap ? BOOTSTRAP_DEVIATION_PCT : ROLLING_DEVIATION_PCT
        const driftPct = (Math.abs(pairMedian - baseline) / baseline) * 100
        if (spreadPct <= SHIFT_MAX_SPREAD_PCT && driftPct > tolerance) {
          const adopted = {
            baseline: Math.round(pairMedian),
            isBootstrap: false,
            shifted: true,
            shiftCorroboratedQuorum: true,
          }
          if (pairMedian > baseline) return adopted
          return currentObservation.populationProof === COUNT_POPULATION_PROOF_EXHAUSTED &&
            previous.population_proof === COUNT_POPULATION_PROOF_EXHAUSTED
            ? { ...adopted, shiftProvenExhausted: true }
            : { ...adopted, shiftProvenReportedPopulation: true }
        }
      }
    }
    // Pre-deploy/manual snapshots carry no trustworthy job-instance identity.
    // They stay visible in the newest-N sequence and break the quorum instead
    // of being filtered out to expose older rows that were not consecutive.
    if (
      recent.length === SHIFT_CONFIRM_CRAWLS - 1 &&
      recent.every((observation) => observation.explicit_cycle)
    ) {
      const counts = [currentObservation.actualCount, ...recent.map((r) => r.actual_count)]
      const recentMedian = median(counts)
      if (recentMedian && recentMedian > 0) {
        const spreadPct = ((Math.max(...counts) - Math.min(...counts)) / recentMedian) * 100
        const tolerance = isBootstrap ? BOOTSTRAP_DEVIATION_PCT : ROLLING_DEVIATION_PCT
        const driftPct = (Math.abs(recentMedian - baseline) / baseline) * 100
        if (spreadPct <= SHIFT_MAX_SPREAD_PCT && driftPct > tolerance) {
          const proposed = Math.round(recentMedian)
          if (recentMedian < baseline) {
            // A sustained DOWNWARD shift needs a human: a deterministic
            // truncation (a lost page, a capped cursor) repeats exactly and is
            // indistinguishable from a genuinely smaller board by count alone.
            // Losing one of five pages is a 20% drop, so no automatic drop
            // floor is safe. Adopt an operator-acknowledged level matching the
            // observed one, or a quorum proven exhausted (below). Upward
            // shifts stay automatic.
            const ack = await readShiftAcknowledgement(sourceId, timeframe, executor)
            if (
              ack !== null &&
              (Math.abs(recentMedian - ack) / ack) * 100 <= SHIFT_MAX_SPREAD_PCT
            ) {
              return {
                baseline: proposed,
                isBootstrap: false,
                shifted: true,
                shiftAcknowledged: true,
              }
            }
            // ...unless the truncation case is excluded by proof: when the
            // current crawl AND every other crawl of the quorum proved its
            // population (exhausted: all pages read up to the declared end
            // signal, distinct keys = accepted rows; reported total: rows =
            // the total the exchange reported on every page), the smaller
            // level is the real board, not a lost page. Rolling active-wallet
            // boards (binance_web3_bsc 7D swings 123-264) and reported-total
            // boards that really shrank (phemex_futures 312 -> 224,
            // kucoin_futures 30D 203 -> 58, 2026-11-30) otherwise wait on an
            // ack forever. One unproven crawl keeps the human gate.
            const proofs = [
              currentObservation.populationProof,
              ...recent.map((observation) => observation.population_proof),
            ]
            if (proofs.every(isCountPopulationProof)) {
              return proofs.every((proof) => proof === COUNT_POPULATION_PROOF_EXHAUSTED)
                ? {
                    baseline: proposed,
                    isBootstrap: false,
                    shifted: true,
                    shiftProvenExhausted: true,
                  }
                : {
                    baseline: proposed,
                    isBootstrap: false,
                    shifted: true,
                    shiftProvenReportedPopulation: true,
                  }
            }
            return {
              baseline,
              isBootstrap,
              shiftPendingConfirmation: { proposedBaseline: proposed, currentBaseline: baseline },
            }
          }
          return { baseline: proposed, isBootstrap: false, shifted: true }
        }
      }
    }
    // Moving board (#1183). The two quorums above ask the confirming crawls
    // to agree with each other; a board that moves by more than the spread
    // every cycle never satisfies them and stays held until its last PASSED
    // snapshot goes stale (bitget_bots_spot 30D, 2026-12-14/15:
    // 135 -> 120 -> 104 -> 84, every crawl matching the total the exchange
    // reported). When the current crawl and BOTH previous independent cycles
    // carry a count the exchange reported and the crawl matched, and all
    // three lie beyond the tolerance on the same side of the baseline, the
    // old level is disproved three times over and the newest reading is the
    // board: adopt the current count. A momentary misreport would have to
    // repeat for three consecutive cycles; a lost page or a capped cursor
    // leaves rows < reported total and carries no proof at all.
    if (
      recent.length === SHIFT_CONFIRM_CRAWLS - 1 &&
      recent.every(
        (observation) =>
          observation.explicit_cycle &&
          countPinnedByReportedTotal(
            observation.population_proof,
            observation.reported_total_corroborated
          )
      ) &&
      countPinnedByReportedTotal(
        currentObservation.populationProof,
        currentObservation.reportedTotalCorroborated
      ) &&
      Number.isFinite(currentObservation.actualCount) &&
      currentObservation.actualCount > 0
    ) {
      const counts = [currentObservation.actualCount, ...recent.map((r) => r.actual_count)]
      const tolerance = isBootstrap ? BOOTSTRAP_DEVIATION_PCT : ROLLING_DEVIATION_PCT
      const allBelow = counts.every((count) => ((baseline - count) / baseline) * 100 > tolerance)
      const allAbove = counts.every((count) => ((count - baseline) / baseline) * 100 > tolerance)
      if (allBelow || allAbove) {
        const adopted = {
          baseline: Math.round(currentObservation.actualCount),
          isBootstrap: false,
          shifted: true,
          shiftMovingBoard: true,
        }
        if (allAbove) return adopted
        const proofs = [
          currentObservation.populationProof,
          ...recent.map((observation) => observation.population_proof),
        ]
        return proofs.every((proof) => proof === COUNT_POPULATION_PROOF_EXHAUSTED)
          ? { ...adopted, shiftProvenExhausted: true }
          : { ...adopted, shiftProvenReportedPopulation: true }
      }
    }
  }

  // snapshots.baseline_used is an int column — an even-length median
  // (e.g. 1663.5) is already rounded above.
  return { baseline, isBootstrap }
}
