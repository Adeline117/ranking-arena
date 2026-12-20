/**
 * Serving-layer publish gate (spec §2.1 STAGING→SERVING, §5.1).
 *
 * Tier-A flow: RAW written → rows parsed+validated → snapshot row records
 * the count-check verdict → ONLY IF PASSED do entries/traders/headline
 * stats reach serving (transactionally). A failed snapshot leaves the last
 * good snapshot live; serving reads always resolve "latest passed".
 *
 * WORKER-ONLY MODULE (direct PG).
 */

import { getIngestPool, ingestClientConnect, type IngestQueryExecutor } from '../db'
import { PROFILE_IDENTITY_UPDATE_SQL } from './profile-identity-sql'
import type {
  BoardSeriesBlock,
  ParsedLeaderboardRow,
  ParsedPosition,
  ParsedProfile,
  ParsedHistoryRow,
  HistoryKind,
  SourceRow,
  Timeframe,
} from '../core/types'
import type { RejectedRow } from '../staging/validate'
import { PROFILE_PUBLICATION_EPOCH_KEY, PROFILE_STATS_UPSERT_SQL } from './profile-stats-sql'
import { deriveMissingRatios, deriveRiskFromBlocks } from '../core/series-risk'
import { ensureHistoryPartitions } from './history-partitions'
import { HEADLINE_STATS_UPSERT_SQL } from './headline-stats-sql'
import {
  LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT,
  type LeaderboardAcquisitionManifestV4,
} from '../acquisition-manifest'

/** PURE-DEX sources the spec authorizes to self-compute risk from chain data
 *  (§31/32/34: "所有数据要靠我们链上算"). CEX gives real Sharpe on its page —
 *  self-deriving a daily-approx there is inaccurate (user directive 2026-07-02),
 *  so it's gated OUT for every CEX source. */
const SELF_DERIVE_RISK_SOURCES = new Set(['hyperliquid', 'gmx', 'gtrade'])
/**
 * Ordering watermark for profile publications. `trader_stats.as_of` cannot
 * serve this purpose: a board and a profile observe different upstream
 * surfaces, while a partial fill crawl deliberately keeps a conservative
 * row-level as_of. Keep the independent watermark in extras until a dedicated
 * field-level provenance table replaces it.
 */
import {
  BOOTSTRAP_DEVIATION_PCT,
  ROLLING_DEVIATION_PCT,
  evaluateCount,
  getCountBaseline,
  type CountBaseline,
  COUNT_POPULATION_PROOF_EXHAUSTED,
  COUNT_POPULATION_PROOF_META_KEY,
  COUNT_POPULATION_PROOF_REPORTED_TOTAL,
  COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY,
  COUNT_SHIFT_ADOPTED_META_KEY,
  type CountPopulationProof,
  type CountVerdict,
} from '../staging/count-check'
import { ledgerOutcomeStatesForManifest } from '../acquisition-attempts'
import { withBoardStyleCategories } from './board-style-categories'
import {
  fenceAttemptBoundLeaderboardPublicationCommit,
  prepareLeaderboardMetricTrust,
  reconcileLeaderboardMetricTrust,
  snapshotLeaderboardTrustValue,
  writeLeaderboardMetricTrust,
  type LeaderboardMetricTrustBundle,
  type MetricTrustWriteReceipt,
  type PreparedLeaderboardAttemptBoundV4Evidence,
  type PreparedLeaderboardMetricTrust,
} from './metric-trust-publish'

async function lockSourcePublication(client: IngestQueryExecutor, sourceId: number): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `arena.publish-board-series:${sourceId}`,
  ])
}

export interface PublishSnapshotInput {
  src: SourceRow
  timeframe: 7 | 30 | 90
  rows: ParsedLeaderboardRow[]
  rejects: RejectedRow[]
  rawObjectId: number | null
  isDerived?: boolean
  /** Override sources.expected_count as the day-one baseline. Producers with
   *  no trustworthy population may pass null; bounded derived boards pass the
   *  size of their native-board eligibility cohort. Once 3 independent
   *  snapshots exist the rolling median takes over. undefined = use the source. */
  expectedCountOverride?: number | null
  /**
   * Versioned count contract. Historical snapshots from other generations are
   * excluded from rolling-baseline and level-shift evidence. Bump deliberately
   * when a producer's eligibility semantics change.
   */
  countBaselineGeneration?: string
  /**
   * Stable identity of the scheduler crawl cycle. Every retry of the same
   * BullMQ job reuses this id so count-baseline and level-shift evidence can
   * de-duplicate attempts. Omit only for legacy/manual replay paths; omitted
   * observations cannot ratify a sustained level shift.
   */
  observationCycleId?: string
  /**
   * Attempt-bound acquisition that produced `rawObjectId` (its source run).
   * When present, the headline stats upsert stamps the values this board sent
   * as score-input evidence (20261116205144). Must name the same RAW as
   * `rawObjectId`. The trusted (V3) path derives it from its manifest.
   */
  statsEvidence?: { rawObjectId: number; sourceRunId: string } | null
}

export interface PublishTrustedSnapshotInput extends Omit<
  PublishSnapshotInput,
  'rawObjectId' | 'isDerived'
> {
  trust: LeaderboardMetricTrustBundle
}

/** Evidence contract of arena.record_derived_leaderboard_evidence (20261128211446). */
export const DERIVED_LEADERBOARD_EVIDENCE_CONTRACT = 'arena.ingest.derived-leaderboard-evidence@1'
export const DERIVED_LEADERBOARD_EVIDENCE_RPC =
  'arena.record_derived_leaderboard_evidence(bigint,text,bigint[],text,jsonb)'

export type DerivedEvidenceMetric = 'roi' | 'pnl' | 'win_rate'

export interface DerivedLeaderboardEntryEvidence {
  /** arena.traders.id of the entry. */
  traderId: number
  /** Complete profile acquisition outcome that proves `metrics`. */
  profileAttemptSeq: number
  /** Exactly the entry's non-NULL headline metrics (the RPC refuses anything else). */
  metrics: DerivedEvidenceMetric[]
}

/**
 * Evidence chain of one derived board (#616, spec §0): the native cohort
 * snapshots its eligibility came from, its sort metric and, per entry, the
 * profile capture proving every non-NULL headline value. Recorded through
 * arena.record_derived_leaderboard_evidence in the publish transaction.
 */
export interface DerivedLeaderboardEvidenceInput {
  cohortSnapshotIds: number[]
  sortMetric: DerivedEvidenceMetric
  /** exchange_trader_id -> evidence; must cover every row. */
  entries: ReadonlyMap<string, DerivedLeaderboardEntryEvidence>
}

/** Direct publication is reserved for boards derived from our own database. */
export interface PublishDerivedSnapshotInput extends Omit<
  PublishSnapshotInput,
  'rawObjectId' | 'isDerived'
> {
  /**
   * Board time chosen by the producer (database clock, `::text`). The
   * derived producer computes its freshness cutoff from this same instant,
   * so the RPC (which measures against snapshot.scraped_at) sees exactly the
   * cutoff the rows were selected with. Omit for statement_timestamp().
   */
  scrapedAt?: string
  /**
   * Evidence to record in the same transaction. Omit/null only when the RPC
   * is not deployed yet (see derivedLeaderboardEvidenceRpcAvailable).
   */
  evidence?: DerivedLeaderboardEvidenceInput | null
}

export type DerivedEvidenceReceipt =
  | { status: 'recorded'; replayed: boolean; entryCount: number; eligibleCount: number }
  | { status: 'rpc_missing' }

export interface PublishSnapshotResult {
  snapshotId: number
  scrapedAt: string
  verdict: CountVerdict
  published: boolean
  traderIds: Map<string, number> // exchange_trader_id → arena.traders.id
  /** Present only for a fresh commit that adopted a sustained count shift. */
  baselineShifted?: true
  /** With baselineShifted: a downward shift adopted by exhaustion proof, not an ack. */
  baselineShiftProvenExhausted?: true
  /** With baselineShifted: a downward shift adopted by the exchange-reported total (with or without exhaustion), not an ack. */
  baselineShiftProvenReportedPopulation?: true
  trust?: MetricTrustWriteReceipt & { replayed: boolean }
  /** Derived boards only: what happened to the evidence chain. */
  derivedEvidence?: DerivedEvidenceReceipt
}

export class StaleProfilePublicationError extends Error {
  constructor(traderId: number, timeframe: number, asOf: string) {
    super(
      `stale profile publication rejected: trader=${traderId}, timeframe=${timeframe}, as_of=${asOf}`
    )
    this.name = 'StaleProfilePublicationError'
  }
}

export class StaleLeaderboardPublicationError extends Error {
  constructor(sourceSlug: string, timeframe: number, incomingAt: string, latestAt: string) {
    super(
      `stale leaderboard publication rejected: source=${sourceSlug}, timeframe=${timeframe}, ` +
        `incoming=${incomingAt}, latest=${latestAt}`
    )
    this.name = 'StaleLeaderboardPublicationError'
  }
}

async function assertTrustedPublicationIsNewest(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardMetricTrust
): Promise<void> {
  const { rows } = await client.query<{
    database_now: string
    latest_scraped_at: string | null
  }>(
    `SELECT statement_timestamp()::text AS database_now,
            (
              SELECT scraped_at::text
                FROM arena.leaderboard_snapshots
               WHERE source_id = $1
                 AND timeframe = $2
                 AND count_check_passed
               ORDER BY scraped_at DESC, id DESC
               LIMIT 1
            ) AS latest_scraped_at`,
    [prepared.src.id, prepared.timeframe]
  )
  if (rows.length !== 1) throw new Error('[publish] database clock query returned no row')
  const databaseNow = new Date(rows[0].database_now)
  const incomingAt = new Date(prepared.manifest.completed_at)
  const sourceAsOf = new Date(prepared.sourceAsOf)
  if (
    !Number.isFinite(databaseNow.getTime()) ||
    !Number.isFinite(incomingAt.getTime()) ||
    !Number.isFinite(sourceAsOf.getTime())
  ) {
    throw new Error('[publish] invalid freshness timestamp while ordering trusted snapshots')
  }
  const futureBoundary = databaseNow.getTime() + 5 * 60 * 1000
  if (incomingAt.getTime() > futureBoundary || sourceAsOf.getTime() > futureBoundary) {
    throw new Error('[publish] trusted capture timestamp is more than five minutes in the future')
  }
  if (
    prepared.expectedFields.some(
      (field) => sourceAsOf.getTime() + field.maxFreshnessMs <= databaseNow.getTime()
    )
  ) {
    throw new Error('[publish] trusted capture evidence expired before publication')
  }

  if (rows[0].latest_scraped_at === null) return
  const latestAt = new Date(rows[0].latest_scraped_at)
  if (!Number.isFinite(latestAt.getTime())) {
    throw new Error('[publish] latest snapshot has an invalid freshness timestamp')
  }
  if (latestAt.getTime() >= incomingAt.getTime()) {
    throw new StaleLeaderboardPublicationError(
      prepared.src.slug,
      prepared.timeframe,
      incomingAt.toISOString(),
      latestAt.toISOString()
    )
  }
}

async function insertRejects(
  client: IngestQueryExecutor,
  sourceId: number,
  rawObjectId: number | null,
  rejects: RejectedRow[]
): Promise<void> {
  if (rejects.length === 0) return
  const result = await client.query(
    `INSERT INTO arena.staging_rejects (source_id, raw_object_id, reason, row_payload)
     SELECT $1, $2, r.reason, r.payload
       FROM jsonb_to_recordset($3::jsonb) AS r(reason text, payload jsonb)`,
    [
      sourceId,
      rawObjectId,
      JSON.stringify(rejects.map((r) => ({ reason: r.reason, payload: r.payload ?? {} }))),
    ]
  )
  if (result.rowCount !== rejects.length) {
    throw new Error(
      `[publish] staging reject insert count mismatch: expected=${rejects.length}, actual=${result.rowCount ?? 'unknown'}`
    )
  }
}

/**
 * Rows per statement for a board's traders / entries / headline-stats writes
 * (#687). One statement per whole board made its JSON parameter and execution
 * memory grow with the board (hyperliquid: 47k rows with raw payloads) on a
 * 2 GB database. Every chunk runs inside the caller's transaction, so the
 * publication stays atomic and the summed row counts are checked as before.
 */
export const PUBLISH_ROW_CHUNK = 5_000

export function publishRowChunks<T>(rows: readonly T[], size = PUBLISH_ROW_CHUNK): T[][] {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`[publish] bad chunk size ${size}`)
  const out: T[][] = []
  for (let index = 0; index < rows.length; index += size) out.push(rows.slice(index, index + size))
  return out
}

/** Batch-upsert traders rows; returns exchange_trader_id → id. */
async function upsertTraders(
  client: IngestQueryExecutor,
  sourceId: number,
  rows: ParsedLeaderboardRow[]
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (rows.length === 0) return map
  for (const chunk of publishRowChunks(rows)) {
    const { rows: out } = await client.query<{ id: number; exchange_trader_id: string }>(
      `INSERT INTO arena.traders
       (source_id, exchange_trader_id, nickname, avatar_url_origin, wallet_address,
        trader_kind, bot_strategy, meta, last_seen_at)
     SELECT $1, r.exchange_trader_id, r.nickname, r.avatar_url_origin, r.wallet_address,
            r.trader_kind, r.bot_strategy, COALESCE(r.trader_meta, '{}'::jsonb), now()
       FROM jsonb_to_recordset($2::jsonb) AS r(
         exchange_trader_id text, nickname text, avatar_url_origin text,
         wallet_address text, trader_kind text, bot_strategy text, trader_meta jsonb)
     ON CONFLICT (source_id, exchange_trader_id) DO UPDATE SET
       nickname          = COALESCE(EXCLUDED.nickname, arena.traders.nickname),
       avatar_url_origin = COALESCE(EXCLUDED.avatar_url_origin, arena.traders.avatar_url_origin),
       wallet_address    = COALESCE(EXCLUDED.wallet_address, arena.traders.wallet_address),
       meta              = arena.traders.meta || EXCLUDED.meta,
       last_seen_at      = now()
     WHERE arena.traders.trader_kind IS NOT DISTINCT FROM EXCLUDED.trader_kind
       AND arena.traders.bot_strategy IS NOT DISTINCT FROM EXCLUDED.bot_strategy
     RETURNING id, exchange_trader_id`,
      [
        sourceId,
        JSON.stringify(
          chunk.map((r) => ({
            exchange_trader_id: r.exchangeTraderId,
            nickname: r.nickname,
            avatar_url_origin: r.avatarUrlOrigin,
            wallet_address: r.walletAddress,
            trader_kind: r.traderKind,
            bot_strategy: r.botStrategy,
            trader_meta: r.traderMeta ?? null,
          }))
        ),
      ]
    )
    if (out.length !== chunk.length) {
      throw new Error(
        `[publish] trader identity conflict: expected=${chunk.length}, matched=${out.length}`
      )
    }
    for (const row of out) map.set(row.exchange_trader_id, row.id)
  }
  return map
}

function verdictFromStored(
  actualCount: number,
  baselineUsed: number | null,
  passed: boolean
): CountVerdict {
  return {
    passed,
    baselineUsed,
    deviationPct:
      baselineUsed === null || baselineUsed <= 0
        ? null
        : (Math.abs(actualCount - baselineUsed) / baselineUsed) * 100,
  }
}

interface InternalPublishSnapshotInput extends PublishSnapshotInput {
  preparedTrust: PreparedLeaderboardMetricTrust | null
  /**
   * The validated V4 (partitioned) manifest of an attempt-bound publication
   * that carries no prepared metric trust (#946). Read only for the count
   * gate's population proof; null on every other path.
   */
  countProofManifest?: LeaderboardAcquisitionManifestV4 | null
  /** Producer-chosen board time (derived boards only). */
  scrapedAt?: string
  /** Evidence chain to record in the transaction (derived boards only). */
  derivedEvidence?: DerivedLeaderboardEvidenceInput | null
}

export interface LeaderboardSourceAuthorityGuard {
  (transaction: IngestQueryExecutor): Promise<void>
}

interface LeaderboardAttemptFencePreparation {
  (transaction: IngestQueryExecutor): Promise<void>
}

/**
 * Publish one Tier-A leaderboard crawl through the gate.
 * Headline stats upsert uses COALESCE so a sparse board never erases
 * richer profile-crawl data; roi/pnl/win_rate from the board are
 * authoritative for ranking (cross-checked against profiles per §5.3).
 */
/** A manifest the count gate may read its population proof from. */
type CountProofManifest =
  | PreparedLeaderboardMetricTrust['manifest']
  | LeaderboardAcquisitionManifestV4

/**
 * Population proof for the count gate (count-check.ts CountPopulationProof).
 * Only a trusted capture with verified capture evidence and no caller or
 * safety limit can carry one:
 * - COUNT_POPULATION_PROOF_EXHAUSTED: the manifest carries an exhaustion
 *   completeness block and its centrally derived assessment is
 *   complete/verified;
 * - COUNT_POPULATION_PROOF_REPORTED_TOTAL: no exhaustion block, the centrally
 *   derived assessment is complete/verified, the population report is
 *   consistent across pages, and the reported value equals the accepted
 *   population and the published row count, with no rejected or
 *   deduplicated rows. A lost page or capped cursor cannot satisfy this.
 * Unknown/partial, untrusted and derived publications (no validated
 * manifest) never carry either. A partitioned (V4) manifest is judged by its
 * board-level population block, which sums its partitions (#946).
 */
function countPopulationProof(
  manifest: CountProofManifest | null,
  publishedRowCount: number
): CountPopulationProof | null {
  if (manifest === null) return null
  if (
    manifest.capture_evidence_state !== 'verified' ||
    manifest.caller_limited ||
    manifest.safety_limited
  ) {
    return null
  }
  if (ledgerOutcomeStatesForManifest(manifest).exhaustionVerified) {
    return COUNT_POPULATION_PROOF_EXHAUSTED
  }
  if ('completeness' in manifest && manifest.completeness) return null
  if (
    manifest.assessment?.acquisition_state !== 'complete' ||
    manifest.assessment.population_state !== 'verified'
  ) {
    return null
  }
  // Re-checked here rather than trusted from the assessment alone, and bound
  // to the row count the gate actually compares.
  const population = manifest.population
  const report = population?.reports?.population
  return report?.state === 'consistent' &&
    Number.isSafeInteger(report.value) &&
    report.value !== null &&
    report.value > 0 &&
    report.value === population.accepted_population &&
    report.value === publishedRowCount &&
    population.rejected_row_count === 0 &&
    population.deduplicated_row_count === 0
    ? COUNT_POPULATION_PROOF_REPORTED_TOTAL
    : null
}

/**
 * Whether an exhaustion proof is corroborated by the exchange's own board
 * total (count-check.ts COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY). True
 * only for a proof of COUNT_POPULATION_PROOF_EXHAUSTED whose exhaustion block
 * is of kind reported_total_drift: that proof was verified against the total
 * reported on every page, within the declared drift and matching the distinct
 * rows read. Every other exhaustion kind (token, re-read) proves the end of
 * the board without an exchange-stated size.
 */
function countReportedTotalCorroborated(
  manifest: CountProofManifest | null,
  populationProof: CountPopulationProof | null
): boolean {
  if (manifest === null || populationProof !== COUNT_POPULATION_PROOF_EXHAUSTED) return false
  if (!('completeness' in manifest) || !manifest.completeness) return false
  // Read defensively: anything but the exact kind is "not corroborated".
  const version: { kind?: unknown } | undefined = manifest.completeness.board_version
  return version?.kind === 'reported_total_drift'
}

/**
 * Count baseline of a derived board (#1041): the size of the native cohort it
 * was derived from this cycle, which its producer passes as the expected
 * count. A derived board holds at most one row per cohort member, so that
 * size is its exact upper bound, known fresh every cycle; the board's own
 * earlier row counts are not a reference once the native cohort changes
 * (okx_futures 7D / 30D: native 90D 164 -> 141, derived 132 held against a
 * rolling 161 and, having no population proof, waiting on a manual
 * acknowledgement every time). Judged with the rolling tolerance, never the
 * bootstrap one, and with no level-shift logic: there is no level to adopt.
 * null = not a derived board, or no usable cohort size (legacy callers), so
 * the rolling baseline applies as before.
 */
function derivedCohortBaseline(
  isDerived: boolean,
  expectedCount: number | null
): CountBaseline | null {
  if (!isDerived || expectedCount === null) return null
  if (!Number.isSafeInteger(expectedCount) || expectedCount <= 0) return null
  return { baseline: expectedCount, isBootstrap: false }
}

function expectedLeaderboardCount(input: InternalPublishSnapshotInput): number | null {
  return input.expectedCountOverride !== undefined
    ? input.expectedCountOverride
    : input.src.expected_count
}

async function publishLeaderboardSnapshotTransactionInternal(
  client: IngestQueryExecutor,
  input: InternalPublishSnapshotInput,
  sourceAuthorityGuard?: LeaderboardSourceAuthorityGuard,
  prepareAttemptFence?: LeaderboardAttemptFencePreparation
): Promise<PublishSnapshotResult> {
  const { src, timeframe, rows, rejects, rawObjectId, preparedTrust } = input
  const countBaselineGeneration = input.countBaselineGeneration?.trim() || null
  if (
    countBaselineGeneration !== null &&
    !/^[a-z0-9][a-z0-9:_-]{0,63}$/i.test(countBaselineGeneration)
  ) {
    throw new Error(`[publish] invalid count baseline generation: ${countBaselineGeneration}`)
  }
  const expectedCount = expectedLeaderboardCount(input)
  const statsEvidence = preparedTrust
    ? {
        rawObjectId: preparedTrust.artifacts.sourcePayload.id,
        sourceRunId: preparedTrust.sourceRunId,
      }
    : (input.statsEvidence ?? null)
  if (
    statsEvidence !== null &&
    (statsEvidence.rawObjectId !== rawObjectId ||
      !Number.isSafeInteger(statsEvidence.rawObjectId) ||
      statsEvidence.rawObjectId <= 0 ||
      !/^[0-9a-f]{64}$/.test(statsEvidence.sourceRunId))
  ) {
    throw new Error('[publish] stats evidence must name the snapshot RAW and a source run digest')
  }

  // A snapshot and its board series are separate transactions in Tier A.
  // Sharing this source lock with replay prevents an older RAW re-parse
  // from crossing a newer snapshot commit and winning the final write.
  await lockSourcePublication(client, src.id)
  if (sourceAuthorityGuard !== undefined) {
    await sourceAuthorityGuard(client)
  }

  if (preparedTrust) {
    const existing = await reconcileLeaderboardMetricTrust(client, preparedTrust)
    if (existing) {
      if (existing.expectedCount !== expectedCount) {
        throw new Error('[publish] existing trusted snapshot expected_count conflicts with retry')
      }
      if (preparedTrust.manifest.data_contract === LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT) {
        await prepareAttemptFence?.(client)
        await fenceAttemptBoundLeaderboardPublicationCommit(client, preparedTrust)
      }
      return {
        snapshotId: existing.snapshotId,
        scrapedAt: existing.scrapedAt,
        verdict: verdictFromStored(existing.actualCount, existing.baselineUsed, true),
        published: true,
        traderIds: existing.traderIds,
        trust: existing.trust,
      }
    }
    await assertTrustedPublicationIsNewest(client, preparedTrust)
  }

  // Count evidence must be read only after the source publication lock and
  // on this same transaction client. Concurrent publishers can no longer
  // evaluate against a baseline that changed before their own commit.
  const countProofManifest = preparedTrust?.manifest ?? input.countProofManifest ?? null
  const populationProof = input.isDerived
    ? null
    : countPopulationProof(countProofManifest, rows.length)
  const reportedTotalCorroborated = countReportedTotalCorroborated(
    countProofManifest,
    populationProof
  )
  const {
    baseline,
    isBootstrap,
    shifted,
    shiftProvenExhausted,
    shiftCorroboratedQuorum,
    shiftProvenReportedPopulation,
    shiftMovingBoard,
    shiftPendingConfirmation,
  } =
    derivedCohortBaseline(input.isDerived === true, expectedCount) ??
    (await getCountBaseline(
      src.id,
      timeframe,
      expectedCount,
      {
        actualCount: rows.length,
        cycleId: input.observationCycleId?.trim() || null,
        baselineGeneration: countBaselineGeneration,
        populationProof,
        reportedTotalCorroborated,
      },
      client
    ))
  const verdict = evaluateCount(
    rows.length,
    baseline,
    isBootstrap ? BOOTSTRAP_DEVIATION_PCT : ROLLING_DEVIATION_PCT
  )
  if (shiftPendingConfirmation) {
    console.error(
      `[publish] ${src.slug} tf${timeframe}: sustained DOWNWARD level-shift to ` +
        `${shiftPendingConfirmation.proposedBaseline} (baseline ${shiftPendingConfirmation.currentBaseline}) ` +
        `held for manual confirmation; set arena.sources.meta.count_shift_ack.${timeframe} to accept`
    )
  }

  const { rows: snap } = await client.query<{ id: number; scraped_at: string }>(
    `INSERT INTO arena.leaderboard_snapshots
         (source_id, timeframe, scraped_at, expected_count, actual_count, baseline_used,
          count_check_passed, is_derived, raw_object_id, meta)
       VALUES ($1, $2, COALESCE($3::timestamptz, statement_timestamp()),
               $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, scraped_at::text AS scraped_at`,
    // ::text — node-pg would otherwise hydrate a JS Date (ms precision),
    // truncating pg's microseconds; entries.scraped_at must round-trip
    // losslessly so it stays exactly equal to the snapshot row's value.
    [
      src.id,
      timeframe,
      preparedTrust?.manifest.completed_at ?? input.scrapedAt ?? null,
      expectedCount,
      rows.length,
      verdict.baselineUsed,
      verdict.passed,
      input.isDerived ?? false,
      rawObjectId,
      JSON.stringify({
        ...(input.observationCycleId?.trim()
          ? { observation_cycle_id: input.observationCycleId.trim() }
          : {}),
        ...(countBaselineGeneration ? { count_baseline_generation: countBaselineGeneration } : {}),
        // An adopted level-shift that passed anchors later baselines
        // (count-check.ts COUNT_SHIFT_ADOPTED_META_KEY).
        ...(shifted && verdict.passed && baseline !== null
          ? { [COUNT_SHIFT_ADOPTED_META_KEY]: baseline }
          : {}),
        // Every proven snapshot, passing or not: later crawls read it to know
        // which members of their confirming quorum were proven, and how.
        ...(populationProof ? { [COUNT_POPULATION_PROOF_META_KEY]: populationProof } : {}),
        // Next to the proof, passing or not: lets a later crawl ratify a
        // downward shift on the shorter corroborated quorum (#893).
        ...(reportedTotalCorroborated
          ? { [COUNT_REPORTED_TOTAL_CORROBORATED_META_KEY]: true }
          : {}),
        // Audit trail: this downward shift was adopted by proof, not an ack.
        ...(shiftProvenExhausted && verdict.passed ? { count_shift_proven_exhausted: true } : {}),
        // Audit trail: adopted on two corroborated crawls instead of three.
        ...(shiftCorroboratedQuorum && verdict.passed
          ? { count_shift_corroborated_quorum: true }
          : {}),
        ...(shiftProvenReportedPopulation && verdict.passed
          ? { count_shift_proven_reported_population: true }
          : {}),
        // Audit trail: adopted from three proven crawls that all left the
        // old level without agreeing with each other (#1183).
        ...(shiftMovingBoard && verdict.passed ? { count_shift_moving_board: true } : {}),
        // Read by the freshness sentinel, which alerts for manual confirmation.
        ...(shiftPendingConfirmation
          ? {
              count_shift_pending: {
                proposed_baseline: shiftPendingConfirmation.proposedBaseline,
                current_baseline: shiftPendingConfirmation.currentBaseline,
              },
            }
          : {}),
        ...(preparedTrust
          ? {
              source_run_id: preparedTrust.sourceRunId,
              manifest_raw_object_id: preparedTrust.artifacts.populationManifest.id,
              acquisition_contract: preparedTrust.manifest.data_contract,
            }
          : {}),
      }),
    ]
  )
  if (snap.length !== 1) throw new Error('[publish] snapshot insert count mismatch')
  const snapshotId = snap[0].id
  const scrapedAt = snap[0].scraped_at

  await insertRejects(client, src.id, rawObjectId, rejects)

  let traderIds = new Map<string, number>()
  if (verdict.passed && rows.length > 0) {
    // #1621: a native board of MEXC / Gate / XT stores each trader's unified
    // style categories on the trader (board-style-categories.ts). A derived
    // board's rows carry no labels and must not erase them.
    traderIds = await upsertTraders(
      client,
      src.id,
      input.isDerived ? rows : withBoardStyleCategories(src.slug, timeframe, scrapedAt, rows)
    )
    if (traderIds.size !== rows.length) {
      throw new Error(
        `[publish] trader upsert count mismatch: expected=${rows.length}, actual=${traderIds.size}`
      )
    }

    let entriesInserted = 0
    for (const chunk of publishRowChunks(rows)) {
      const entries = await client.query(
        `INSERT INTO arena.leaderboard_entries
           (scraped_at, snapshot_id, trader_id, timeframe, rank,
            headline_roi, headline_pnl, headline_win_rate, currency, raw)
         SELECT $1, $2, t.id, $3, r.rank, r.roi, r.pnl, r.win_rate, $4, r.raw
           FROM jsonb_to_recordset($5::jsonb) AS r(
             exchange_trader_id text, rank int, roi numeric, pnl numeric,
             win_rate numeric, raw jsonb)
           JOIN arena.traders t
             ON t.source_id = $6 AND t.exchange_trader_id = r.exchange_trader_id`,
        [
          scrapedAt,
          snapshotId,
          timeframe,
          src.currency,
          JSON.stringify(
            chunk.map((r) => ({
              exchange_trader_id: r.exchangeTraderId,
              rank: r.rank,
              roi: r.headlineRoi,
              pnl: r.headlinePnl,
              win_rate: r.headlineWinRate,
              raw: r.raw,
            }))
          ),
          src.id,
        ]
      )
      entriesInserted += entries.rowCount ?? 0
      if (entries.rowCount !== chunk.length) break
    }
    if (entriesInserted !== rows.length) {
      throw new Error(
        `[publish] leaderboard entry insert count mismatch: expected=${rows.length}, actual=${entriesInserted}`
      )
    }

    // Native upstream boards may seed headline stats (Tier A guarantee:
    // profile first screen renders with zero on-demand fetching, spec
    // §2.3-A). A derived board is built FROM trader_stats, so writing its
    // rows back would manufacture a new as_of and keep stale substrate alive
    // forever. Derived snapshots therefore publish membership/ranks only.
    //
    // mdd/sharpe/aum/copier_count: board-level stats for PROFILE-LESS sources
    // (blofin). Parsers that DON'T set them send null, and the
    // COALESCE(EXCLUDED, existing) keeps any richer profile-crawl value — so
    // this never clobbers profile sources, but backfills profile-less ones.
    if (!input.isDerived) {
      let statsUpserted = 0
      for (const chunk of publishRowChunks(rows)) {
        const stats = await client.query(HEADLINE_STATS_UPSERT_SQL, [
          timeframe,
          scrapedAt,
          src.currency,
          JSON.stringify(
            chunk.map((r) => ({
              exchange_trader_id: r.exchangeTraderId,
              roi: r.headlineRoi,
              pnl: r.headlinePnl,
              win_rate: r.headlineWinRate,
              mdd: r.headlineMdd ?? null,
              sharpe: r.headlineSharpe ?? null,
              aum: r.headlineAum ?? null,
              copier_count: r.headlineCopierCount ?? null,
              copier_pnl: r.headlineCopierPnl ?? null,
              volume: r.headlineVolume ?? null,
              win_positions: r.headlineWinPositions ?? null,
              total_positions: r.headlineTotalPositions ?? null,
              holding_hours: r.headlineHoldingDurationHours ?? null,
              extras: r.headlineExtras ?? null,
            }))
          ),
          src.id,
          statsEvidence?.rawObjectId ?? null,
          statsEvidence?.sourceRunId ?? null,
        ])
        statsUpserted += stats.rowCount ?? 0
        if (stats.rowCount !== chunk.length) break
      }
      if (statsUpserted !== rows.length) {
        throw new Error(
          `[publish] headline stats upsert count mismatch: expected=${rows.length}, actual=${statsUpserted}`
        )
      }
    }
  }

  let trustReceipt: (MetricTrustWriteReceipt & { replayed: boolean }) | undefined
  if (preparedTrust && verdict.passed) {
    const written = await writeLeaderboardMetricTrust(client, preparedTrust, {
      snapshotId,
      snapshotScrapedAt: scrapedAt,
      traderIds,
    })
    trustReceipt = { ...written, replayed: false }
    if (preparedTrust.manifest.data_contract === LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT) {
      await prepareAttemptFence?.(client)
      await fenceAttemptBoundLeaderboardPublicationCommit(client, preparedTrust)
    }
  }

  return {
    snapshotId,
    scrapedAt,
    verdict,
    published: verdict.passed,
    traderIds,
    ...(shifted ? { baselineShifted: true as const } : {}),
    ...(shifted && shiftProvenExhausted ? { baselineShiftProvenExhausted: true as const } : {}),
    ...(shifted && shiftProvenReportedPopulation
      ? { baselineShiftProvenReportedPopulation: true as const }
      : {}),
    ...(trustReceipt ? { trust: trustReceipt } : {}),
  }
}

function reportCommittedBaselineShift(
  input: Pick<InternalPublishSnapshotInput, 'src' | 'timeframe' | 'rows'>,
  result: PublishSnapshotResult
): void {
  if (!result.baselineShifted) return
  try {
    console.warn(
      `[publish] ${input.src.slug} tf${input.timeframe}: sustained level-shift detected — ` +
        `adopting new baseline ${result.verdict.baselineUsed} ` +
        `(was frozen, board un-stuck), actual=${input.rows.length}`
    )
  } catch {
    // A logging sink must never turn a confirmed database commit into a
    // reported publication failure.
  }
}

/**
 * Deploy-order fallback (#616 step 4). The worker may roll out before
 * 20261128211446 is applied; then derive-boards publishes exactly as before
 * (no evidence, legacy row selection) instead of stopping derived boards.
 * That state is an operator error, so it is logged at error level, at most
 * once per interval, with the number of occurrences since the last line.
 */
export const DERIVED_EVIDENCE_RPC_MISSING_LOG_INTERVAL_MS = 10 * 60_000
let derivedEvidenceRpcMissingCount = 0
let derivedEvidenceRpcMissingLoggedAt = Number.NEGATIVE_INFINITY

export function reportDerivedLeaderboardEvidenceRpcMissing(
  context: string,
  now: number = Date.now()
): void {
  derivedEvidenceRpcMissingCount += 1
  if (now - derivedEvidenceRpcMissingLoggedAt < DERIVED_EVIDENCE_RPC_MISSING_LOG_INTERVAL_MS) {
    return
  }
  const occurrences = derivedEvidenceRpcMissingCount
  derivedEvidenceRpcMissingCount = 0
  derivedEvidenceRpcMissingLoggedAt = now
  console.error(
    `[publish] ${DERIVED_LEADERBOARD_EVIDENCE_RPC} is not deployed (${context}); ` +
      `derived boards publish WITHOUT an evidence chain (pre-#616 behaviour). ` +
      `occurrences since last report: ${occurrences}. Apply 20261128211446.`
  )
}

/** Test-only: reset the rate-limited missing-RPC reporter. */
export function resetDerivedLeaderboardEvidenceRpcMissingReporter(): void {
  derivedEvidenceRpcMissingCount = 0
  derivedEvidenceRpcMissingLoggedAt = Number.NEGATIVE_INFINITY
}

/** Read-only catalog check: is the derived evidence RPC deployed? */
export async function derivedLeaderboardEvidenceRpcAvailable(): Promise<boolean> {
  const { rows } = await getIngestPool().query<{ available: boolean }>(
    `SELECT pg_catalog.to_regprocedure($1) IS NOT NULL AS available`,
    [DERIVED_LEADERBOARD_EVIDENCE_RPC]
  )
  return rows[0]?.available === true
}

function databaseErrorField(value: unknown, field: 'code' | 'message'): string {
  if (typeof value !== 'object' || value === null || !(field in value)) return ''
  return String((value as Record<string, unknown>)[field])
}

/** 42883 that names the evidence RPC itself (not a function it calls). */
export function isMissingDerivedEvidenceRpcError(error: unknown): boolean {
  return (
    databaseErrorField(error, 'code') === '42883' &&
    databaseErrorField(error, 'message').includes('record_derived_leaderboard_evidence')
  )
}

export class DerivedLeaderboardEvidenceError extends Error {
  readonly code: string
  constructor(snapshotId: number, cause: unknown) {
    const message = databaseErrorField(cause, 'message') || String(cause)
    super(`[publish] derived evidence for snapshot ${snapshotId} refused: ${message}`, { cause })
    this.name = 'DerivedLeaderboardEvidenceError'
    this.code = databaseErrorField(cause, 'code')
  }
}

function headlineMetrics(row: ParsedLeaderboardRow): DerivedEvidenceMetric[] {
  const metrics: DerivedEvidenceMetric[] = []
  if (row.headlinePnl !== null) metrics.push('pnl')
  if (row.headlineRoi !== null) metrics.push('roi')
  if (row.headlineWinRate !== null) metrics.push('win_rate')
  return metrics
}

/** Mirror the RPC's per-entry shape checks before opening a transaction. */
function assertDerivedEvidenceCoversRows(
  rows: readonly ParsedLeaderboardRow[],
  evidence: DerivedLeaderboardEvidenceInput
): void {
  const cohort = evidence.cohortSnapshotIds
  if (
    cohort.length < 1 ||
    cohort.length > 3 ||
    new Set(cohort).size !== cohort.length ||
    cohort.some((id) => !Number.isSafeInteger(id) || id <= 0)
  ) {
    throw new TypeError('[publish] derived evidence cohort must be 1 to 3 distinct snapshot ids')
  }
  if (evidence.entries.size !== rows.length) {
    throw new TypeError(
      `[publish] derived evidence covers ${evidence.entries.size} of ${rows.length} rows`
    )
  }
  const traderIds = new Set<number>()
  for (const row of rows) {
    const entry = evidence.entries.get(row.exchangeTraderId)
    if (!entry) {
      throw new TypeError(`[publish] derived row ${row.exchangeTraderId} has no evidence`)
    }
    if (
      !Number.isSafeInteger(entry.traderId) ||
      entry.traderId <= 0 ||
      !Number.isSafeInteger(entry.profileAttemptSeq) ||
      entry.profileAttemptSeq <= 0 ||
      traderIds.has(entry.traderId)
    ) {
      throw new TypeError(`[publish] derived row ${row.exchangeTraderId} has malformed evidence`)
    }
    traderIds.add(entry.traderId)
    const expected = headlineMetrics(row)
    const metrics = [...entry.metrics].sort()
    if (metrics.join(',') !== expected.join(',')) {
      throw new TypeError(
        `[publish] derived row ${row.exchangeTraderId} evidence [${metrics}] is not its ` +
          `non-NULL headlines [${expected}]`
      )
    }
    if (!metrics.includes(evidence.sortMetric)) {
      throw new TypeError(
        `[publish] derived row ${row.exchangeTraderId} has no proven ${evidence.sortMetric}`
      )
    }
  }
}

interface DerivedEvidenceRpcRow {
  recorded_snapshot_id: number | string
  recorded_eligible_count: number
  recorded_entry_count: number
  replayed: boolean
}

/**
 * Record the evidence chain inside the publish transaction. A refusal throws
 * (the caller rolls the whole derived publication back). Only a 42883 naming
 * the RPC is absorbed, behind a savepoint, as the deploy-order fallback.
 */
async function recordDerivedLeaderboardEvidence(
  client: IngestQueryExecutor,
  input: InternalPublishSnapshotInput,
  evidence: DerivedLeaderboardEvidenceInput,
  result: PublishSnapshotResult
): Promise<DerivedEvidenceReceipt> {
  const entries = input.rows.map((row) => {
    const entry = evidence.entries.get(row.exchangeTraderId)!
    const upserted = result.traderIds.get(row.exchangeTraderId)
    if (upserted !== entry.traderId) {
      throw new Error(
        `[publish] derived row ${row.exchangeTraderId} evidence names trader ` +
          `${entry.traderId}, the board wrote ${upserted ?? 'none'}`
      )
    }
    return {
      trader_id: entry.traderId,
      profile_attempt_seq: entry.profileAttemptSeq,
      metrics: [...entry.metrics].sort(),
    }
  })

  await client.query('SAVEPOINT derived_leaderboard_evidence')
  let recorded: DerivedEvidenceRpcRow
  try {
    const { rows } = await client.query<DerivedEvidenceRpcRow>(
      `SELECT recorded_snapshot_id, recorded_eligible_count, recorded_entry_count, replayed
         FROM arena.record_derived_leaderboard_evidence(
                $1::bigint, $2::text, $3::bigint[], $4::text, $5::jsonb)`,
      [
        result.snapshotId,
        DERIVED_LEADERBOARD_EVIDENCE_CONTRACT,
        evidence.cohortSnapshotIds,
        evidence.sortMetric,
        JSON.stringify(entries),
      ]
    )
    if (rows.length !== 1 || Number(rows[0].recorded_snapshot_id) !== Number(result.snapshotId)) {
      throw new Error('derived evidence RPC returned an unexpected receipt')
    }
    recorded = rows[0]
  } catch (cause) {
    if (isMissingDerivedEvidenceRpcError(cause)) {
      await client.query('ROLLBACK TO SAVEPOINT derived_leaderboard_evidence')
      await client.query('RELEASE SAVEPOINT derived_leaderboard_evidence')
      reportDerivedLeaderboardEvidenceRpcMissing(
        `${input.src.slug} ${input.timeframe}d snapshot ${result.snapshotId}`
      )
      return { status: 'rpc_missing' }
    }
    throw new DerivedLeaderboardEvidenceError(result.snapshotId, cause)
  }
  await client.query('RELEASE SAVEPOINT derived_leaderboard_evidence')
  if (Number(recorded.recorded_entry_count) !== input.rows.length) {
    throw new DerivedLeaderboardEvidenceError(
      result.snapshotId,
      new Error(`recorded ${recorded.recorded_entry_count} of ${input.rows.length} entries`)
    )
  }
  return {
    status: 'recorded',
    replayed: recorded.replayed === true,
    entryCount: Number(recorded.recorded_entry_count),
    eligibleCount: Number(recorded.recorded_eligible_count),
  }
}

async function publishDerivedLeaderboardSnapshotInternal(
  input: InternalPublishSnapshotInput
): Promise<PublishSnapshotResult> {
  if (input.isDerived !== true || input.rawObjectId !== null || input.preparedTrust !== null) {
    throw new TypeError('[publish] direct leaderboard publication must be derived')
  }
  const evidence = input.derivedEvidence ?? null
  if (evidence !== null) assertDerivedEvidenceCoversRows(input.rows, evidence)
  const client = await ingestClientConnect()
  let transactionOpen = false
  let commitAttempted = false
  let destroyClient = false
  try {
    await client.query('BEGIN')
    transactionOpen = true
    const published = await publishLeaderboardSnapshotTransactionInternal(client, input)
    // Evidence is recorded only for a board whose entries were written; a
    // failed count check publishes the header alone, exactly as before. Any
    // refusal throws here and the catch below rolls the board back.
    const result: PublishSnapshotResult =
      evidence !== null && published.published && input.rows.length > 0
        ? {
            ...published,
            derivedEvidence: await recordDerivedLeaderboardEvidence(
              client,
              input,
              evidence,
              published
            ),
          }
        : published
    commitAttempted = true
    await client.query('COMMIT')
    transactionOpen = false
    reportCommittedBaselineShift(input, result)
    return result
  } catch (cause) {
    if (commitAttempted) {
      // Never issue ROLLBACK on an ambiguous connection. Derived publication
      // retries are source-locked and cycle-deduplicated by the count gate.
      destroyClient = true
      throw cause
    }

    let failure: unknown = cause
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK')
        transactionOpen = false
      } catch (rollbackCause) {
        destroyClient = true
        failure = new AggregateError(
          [
            cause instanceof Error ? cause : new Error(String(cause)),
            rollbackCause instanceof Error ? rollbackCause : new Error(String(rollbackCause)),
          ],
          '[publish] transaction and rollback both failed'
        )
      }
    }
    throw failure
  } finally {
    client.release(destroyClient)
  }
}

function prepareTrustedSnapshotInput(
  input: PublishTrustedSnapshotInput
): InternalPublishSnapshotInput {
  const rejects = snapshotLeaderboardTrustValue(input.rejects)
  const preparedTrust = prepareLeaderboardMetricTrust({
    src: input.src,
    timeframe: input.timeframe,
    rows: input.rows,
    rejectedRowCount: rejects.length,
    bundle: input.trust,
  })
  const cycleId = input.observationCycleId?.trim() || null
  if (cycleId !== preparedTrust.manifest.observation_cycle_id) {
    throw new Error('[publish] observation cycle does not match the canonical capture manifest')
  }
  return {
    src: preparedTrust.src,
    timeframe: preparedTrust.timeframe,
    rows: preparedTrust.rows,
    rejects,
    expectedCountOverride: input.expectedCountOverride,
    countBaselineGeneration: input.countBaselineGeneration,
    observationCycleId: cycleId ?? undefined,
    rawObjectId: preparedTrust.artifacts.sourcePayload.id,
    isDerived: false,
    preparedTrust,
  }
}

/**
 * Query-only Tier-A transaction bodies. Callers own BEGIN/COMMIT and must
 * provide an already-authorized transaction boundary.
 */
export async function publishLeaderboardSnapshotInTransaction(
  transaction: IngestQueryExecutor,
  input: PublishSnapshotInput,
  sourceAuthorityGuard: LeaderboardSourceAuthorityGuard
): Promise<PublishSnapshotResult> {
  if (typeof sourceAuthorityGuard !== 'function') {
    throw new Error('[publish] fenced leaderboard publication requires a source authority guard')
  }
  return publishLeaderboardSnapshotTransactionInternal(
    transaction,
    {
      ...input,
      preparedTrust: null,
    },
    sourceAuthorityGuard
  )
}

/**
 * Claimed V4 (partitioned, attempt-bound) publication. Same transaction body
 * as publishLeaderboardSnapshotInTransaction, plus the count gate's
 * population proof read from the validated V4 manifest (#946): without it a
 * complete, exchange-verified capture was gated and rescanned like an
 * unproven one. `prepared` must be the evidence the caller binds to the
 * snapshot in the same transaction.
 */
export async function publishAttemptBoundV4LeaderboardSnapshotInTransaction(
  transaction: IngestQueryExecutor,
  input: PublishSnapshotInput,
  prepared: Pick<PreparedLeaderboardAttemptBoundV4Evidence, 'manifest' | 'src' | 'timeframe'>,
  sourceAuthorityGuard: LeaderboardSourceAuthorityGuard
): Promise<PublishSnapshotResult> {
  if (typeof sourceAuthorityGuard !== 'function') {
    throw new Error('[publish] fenced leaderboard publication requires a source authority guard')
  }
  if (
    input.isDerived === true ||
    input.src.id !== prepared.src.id ||
    input.timeframe !== prepared.timeframe ||
    prepared.manifest.source.id !== input.src.id ||
    prepared.manifest.timeframe !== input.timeframe
  ) {
    throw new Error('[publish] V4 publication does not match its acquisition manifest')
  }
  return publishLeaderboardSnapshotTransactionInternal(
    transaction,
    { ...input, preparedTrust: null, countProofManifest: prepared.manifest },
    sourceAuthorityGuard
  )
}

export async function publishTrustedLeaderboardSnapshotInTransaction(
  transaction: IngestQueryExecutor,
  input: PublishTrustedSnapshotInput,
  sourceAuthorityGuard: LeaderboardSourceAuthorityGuard
): Promise<PublishSnapshotResult> {
  if (typeof sourceAuthorityGuard !== 'function') {
    throw new Error('[publish] fenced leaderboard publication requires a source authority guard')
  }
  return publishLeaderboardSnapshotTransactionInternal(
    transaction,
    prepareTrustedSnapshotInput(input),
    sourceAuthorityGuard
  )
}

export async function publishDerivedLeaderboardSnapshot(
  input: PublishDerivedSnapshotInput
): Promise<PublishSnapshotResult> {
  if (
    !input.src.timeframes_derived.includes(input.timeframe) ||
    input.src.timeframes_native.includes(input.timeframe)
  ) {
    throw new TypeError(
      '[publish] direct leaderboard publication requires a declared derived-only timeframe'
    )
  }
  const { evidence, ...snapshotInput } = input
  return publishDerivedLeaderboardSnapshotInternal({
    ...snapshotInput,
    rawObjectId: null,
    isDerived: true,
    preparedTrust: null,
    derivedEvidence: evidence ?? null,
  })
}

/**
 * Attempt-bound profile evidence for one stats block (migration
 * 20261116215328): the complete profile acquisition attempt and the metrics it
 * attested. Only the block of `timeframe` is stamped; the table trigger
 * re-checks that the attempt is a complete capture of this trader and
 * timeframe and keeps only metrics whose stored value equals the captured one.
 */
export interface ProfileStatsEvidence {
  attemptSeq: number
  timeframe: Timeframe
  metrics: readonly string[]
}

/** Publish a profile crawl: full stats blocks + chart series + identity refresh. */
export async function publishProfile(
  src: SourceRow,
  traderId: number,
  profile: ParsedProfile,
  // fullSeries false → long-tail: latest snapshot only (spec §13.1)
  opts: { fullSeries: boolean; evidence?: ProfileStatsEvidence | null }
): Promise<void> {
  const client = await ingestClientConnect()
  try {
    await client.query('BEGIN')

    if (profile.nickname || profile.avatarUrlOrigin) {
      // Only a changed identity is written, so a profile crawl never waits
      // for a board publication that holds this trader's row.
      await client.query(PROFILE_IDENTITY_UPDATE_SQL, [
        traderId,
        profile.nickname,
        profile.avatarUrlOrigin,
      ])
    }

    // A parser may prove a short timeframe while a wider one remains partial.
    // Treat each incomplete window as immutable serving state: keep every old
    // typed value/as-of/series and merge only the newest audit evidence.
    const incompleteTimeframes = new Set(
      profile.stats
        .filter((s) => s.extras.profile_window_metrics_complete === false)
        .map((s) => s.timeframe)
    )

    // Self-derived risk ratios are only legitimate for PURE-DEX sources whose
    // data has no exchange-provided value to harvest (spec §31/32/34: HL/GMX/
    // gTrade "所有数据要靠我们链上算"). For CEX the exchange provides the real
    // Sharpe on its page (e.g. Binance) — a daily-approx self-fill would be
    // INACCURATE and must NOT masquerade as the exchange value. Harvest real or
    // leave honest NULL. (User directive 2026-07-02.)
    if (SELF_DERIVE_RISK_SOURCES.has(src.slug)) {
      deriveMissingRatios(
        profile.stats.filter((s) => !incompleteTimeframes.has(s.timeframe)),
        profile.series.filter((s) => !incompleteTimeframes.has(s.timeframe))
      )
    }

    for (const s of profile.stats) {
      if (incompleteTimeframes.has(s.timeframe)) {
        // UPDATE-only is intentional: a cold trader gets no fresh-looking
        // empty row, while a previously proven row keeps every typed column.
        // The as-of predicate prevents an older failed job from overwriting
        // failure evidence produced after a newer successful publication.
        await client.query(
          `UPDATE arena.trader_stats
              SET extras = COALESCE(extras, '{}'::jsonb) || $3::jsonb
            WHERE trader_id = $1 AND timeframe = $2
              AND as_of <= $4::timestamptz`,
          [traderId, s.timeframe, JSON.stringify(s.extras), s.asOf]
        )
        continue
      }

      // A deep-enrichment failure/defer must not erase the last proven fill
      // metrics while the independent portfolio/risk fields keep refreshing.
      // Complete empty activity sets this flag true and intentionally writes 0.
      const preserveFillMetrics = s.extras.fills_metrics_complete === false
      const publicationEpochMs = Date.parse(s.asOf)
      if (!Number.isFinite(publicationEpochMs)) {
        throw new Error(`invalid profile as_of: ${s.asOf}`)
      }
      const persistedExtras = {
        ...s.extras,
        [PROFILE_PUBLICATION_EPOCH_KEY]: publicationEpochMs,
      }
      const stampedEvidence =
        opts.evidence && opts.evidence.timeframe === s.timeframe ? opts.evidence : null
      const statsResult = await client.query(PROFILE_STATS_UPSERT_SQL, [
        traderId,
        s.timeframe,
        s.asOf,
        src.currency,
        s.roi,
        s.pnl,
        s.sharpe,
        s.mdd,
        s.winRate,
        s.winPositions,
        s.totalPositions,
        s.copierPnl,
        s.copierCount,
        s.aum,
        s.volume,
        s.profitShareRate,
        s.holdingDurationAvgHours === null ? null : s.holdingDurationAvgHours * 3600,
        s.tradingPreferences ? JSON.stringify(s.tradingPreferences) : null,
        JSON.stringify(persistedExtras),
        preserveFillMetrics,
        stampedEvidence?.attemptSeq ?? null,
        stampedEvidence ? [...stampedEvidence.metrics] : null,
      ])
      if (statsResult.rowCount === 0) {
        // Throwing keeps the stats + series transaction atomic and prevents
        // Tier-B from marking an out-of-order crawl as freshly profiled.
        throw new StaleProfilePublicationError(traderId, s.timeframe, s.asOf)
      }
    }

    for (const replacement of profile.replaceSeries ?? []) {
      if (incompleteTimeframes.has(replacement.timeframe)) continue
      const declaredMetrics = [
        ...new Set(replacement.metrics.map((metric) => metric.trim())),
      ].filter(Boolean)
      // Tier-C intentionally persists only the newest point. Deleting a proven
      // non-empty replacement first would therefore collapse an existing rich
      // Tier-B chart to one point. Preserve those keys and only upsert their
      // endpoint below. A declared key with no points is still a confirmed
      // empty snapshot, so it must clear stale daily and weekly series even on
      // the long-tail path.
      const metrics = opts.fullSeries
        ? declaredMetrics
        : declaredMetrics.filter(
            (metric) =>
              !profile.series.some(
                (series) =>
                  series.timeframe === replacement.timeframe &&
                  series.metric === metric &&
                  series.points.length > 0
              )
          )
      if (metrics.length === 0) continue
      // A complete rolling-window snapshot owns these series keys. Removing
      // both stores first makes a confirmed empty window clear stale charts;
      // any later insert failure rolls the deletes back with the transaction.
      await client.query(
        `DELETE FROM arena.trader_series_weekly
          WHERE trader_id = $1 AND timeframe = $2 AND metric = ANY($3::text[])`,
        [traderId, replacement.timeframe, metrics]
      )
      await client.query(
        `DELETE FROM arena.trader_series
          WHERE trader_id = $1 AND timeframe = $2 AND metric = ANY($3::text[])`,
        [traderId, replacement.timeframe, metrics]
      )
    }

    for (const series of profile.series) {
      if (incompleteTimeframes.has(series.timeframe)) continue
      const points = opts.fullSeries ? series.points : series.points.slice(-1) // long tail keeps only the latest point
      if (points.length === 0) continue
      await client.query(
        `INSERT INTO arena.trader_series (trader_id, timeframe, metric, ts, value, currency)
         SELECT $1, $2, $3, p.ts::timestamptz, p.value, $4
           FROM jsonb_to_recordset($5::jsonb) AS p(ts text, value numeric)
         ON CONFLICT (trader_id, timeframe, metric, ts)
         DO UPDATE SET value = EXCLUDED.value`,
        [traderId, series.timeframe, series.metric, src.currency, JSON.stringify(points)]
      )
    }

    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/**
 * Board-level "free series" publish (spec §13.1): the Tier-A leaderboard row
 * already carries a per-trader sparkline for SOME sources (okx, toobit, xt,
 * blofin, bitunix, binance_web3), so every ranked trader — not just the topN
 * that Tier-B crawls — gets a chart at zero extra fetch cost. Blocks default
 * to idempotent upsert into the SAME arena.trader_series table the profile
 * crawl writes. An adapter may explicitly mark a proven non-empty complete
 * snapshot for atomic daily+weekly replacement; all other blocks append.
 *
 * `seriesByTrader` keys are exchange_trader_ids; `traderIds` is the
 * exchange_trader_id → arena.traders.id map from the snapshot publish.
 * Returns the number of series points written.
 */
export interface PreparedBoardSeriesRow {
  trader_id: number
  timeframe: number
  metric: string
  ts: string
  value: number
}

export interface PreparedBoardSeriesReplacement {
  trader_id: number
  timeframe: number
  metric: string
}

export interface PublishBoardSeriesOptions {
  /**
   * Exact latest-passed snapshot identity per timeframe. Live Tier-A and RAW
   * replay both pass this so an older crawl cannot publish after a newer one.
   */
  expectedLatestSnapshots: ReadonlyMap<
    number,
    { id: number; rawObjectId: number; scrapedAt: string }
  >
}

export class SupersededBoardSeriesPublicationError extends Error {
  readonly code = 'snapshot_superseded' as const

  constructor(sourceSlug: string, timeframe: number) {
    super(`[board-series] snapshot superseded for ${sourceSlug} ${timeframe}d`)
    this.name = 'SupersededBoardSeriesPublicationError'
  }
}

/** Pure publication-boundary preparation, also used by replay dry-runs. */
export function prepareBoardSeriesRows(
  seriesByTrader: Map<string, BoardSeriesBlock[]>,
  traderIds: Map<string, number>
): {
  rows: PreparedBoardSeriesRow[]
  replacements: PreparedBoardSeriesReplacement[]
  traders: number
} {
  // Flatten to one row-set: {trader_id, timeframe, metric, ts, value},
  // de-duplicated by the (trader_id, timeframe, metric, ts) upsert key —
  // a trader can repeat across board pages, and a sparkline can carry the
  // same date twice; Postgres rejects "ON CONFLICT affecting a row twice"
  // unless we collapse those here first (last value wins).
  const byKey = new Map<string, PreparedBoardSeriesRow>()
  const replacementsByKey = new Map<string, PreparedBoardSeriesReplacement>()
  const tradersSeen = new Set<number>()
  for (const [exchangeTraderId, blocks] of seriesByTrader) {
    const traderId = traderIds.get(exchangeTraderId)
    if (traderId === undefined || !Number.isSafeInteger(traderId) || traderId <= 0) continue
    for (const block of blocks) {
      const metric = typeof block.metric === 'string' ? block.metric.trim() : ''
      if (
        ![7, 30, 90].includes(block.timeframe) ||
        metric.length === 0 ||
        !Array.isArray(block.points)
      ) {
        continue
      }
      let blockHasPublishablePoint = false
      for (const p of block.points) {
        const parsedTs = Date.parse(p.ts)
        if (!Number.isFinite(parsedTs) || !Number.isFinite(p.value)) {
          continue
        }
        const ts = new Date(parsedTs).toISOString()
        byKey.set(`${traderId}|${block.timeframe}|${metric}|${ts}`, {
          trader_id: traderId,
          timeframe: block.timeframe,
          metric,
          ts,
          value: p.value,
        })
        blockHasPublishablePoint = true
        tradersSeen.add(traderId)
      }
      // Fail closed: a replacement declaration is actionable only when the
      // same block contributes at least one valid point. A malformed/empty
      // adapter result must never erase an existing chart.
      if (block.replaceSeries && blockHasPublishablePoint) {
        const key = `${traderId}|${block.timeframe}|${metric}`
        replacementsByKey.set(key, {
          trader_id: traderId,
          timeframe: block.timeframe,
          metric,
        })
      }
    }
  }
  return {
    rows: [...byKey.values()],
    replacements: [...replacementsByKey.values()],
    traders: tradersSeen.size,
  }
}

export interface PreparedBoardSeriesRiskRow {
  trader_id: number
  timeframe: number
  sharpe: number | null
  sortino: number | null
  volatility: number | null
}

export interface PreparedBoardSeriesSnapshotExpectation {
  timeframe: number
  id: number
  rawObjectId: number
  scrapedAt: string
}

export interface PreparedBoardSeriesSnapshotMembership {
  exchange_trader_id: string
  trader_id: number
  timeframe: number
  snapshot_id: number
  raw_object_id: number
}

export interface PreparedBoardSeriesPublication {
  readonly derivedRiskRows: readonly PreparedBoardSeriesRiskRow[]
  readonly expectedLatestSnapshots: readonly PreparedBoardSeriesSnapshotExpectation[]
  readonly replacements: readonly PreparedBoardSeriesReplacement[]
  readonly rows: readonly PreparedBoardSeriesRow[]
  readonly snapshotMemberships: readonly PreparedBoardSeriesSnapshotMembership[]
  readonly source: Readonly<Pick<SourceRow, 'currency' | 'fetch_region' | 'id' | 'slug'>>
  readonly traders: number
}

const PREPARED_BOARD_SERIES_PUBLICATIONS = new WeakSet<object>()

function freezeBoardSeriesRows<T extends object>(rows: readonly T[]): readonly Readonly<T>[] {
  return Object.freeze(rows.map((row) => Object.freeze({ ...row })))
}

function snapshotBoardSeriesExpectation(
  timeframe: unknown,
  value: unknown,
  sourceSlug: string
): PreparedBoardSeriesSnapshotExpectation {
  if (
    ![7, 30, 90].includes(timeframe as number) ||
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  ) {
    throw new Error(`[board-series] snapshot guard malformed for ${sourceSlug}`)
  }
  const prototype = Object.getPrototypeOf(value)
  const names = Object.getOwnPropertyNames(value).sort()
  const descriptors = Object.getOwnPropertyDescriptors(value)
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    names.join('\u0000') !== ['id', 'rawObjectId', 'scrapedAt'].join('\u0000') ||
    !('value' in descriptors.id) ||
    !('value' in descriptors.rawObjectId) ||
    !('value' in descriptors.scrapedAt)
  ) {
    throw new Error(`[board-series] snapshot guard malformed for ${sourceSlug}`)
  }
  const id: unknown = descriptors.id.value
  const rawObjectId: unknown = descriptors.rawObjectId.value
  const scrapedAt: unknown = descriptors.scrapedAt.value
  const scrapedAtMs = typeof scrapedAt === 'string' ? Date.parse(scrapedAt) : Number.NaN
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof rawObjectId !== 'number' ||
    !Number.isSafeInteger(rawObjectId) ||
    rawObjectId <= 0 ||
    typeof scrapedAt !== 'string' ||
    !Number.isFinite(scrapedAtMs) ||
    new Date(scrapedAtMs).toISOString() !== scrapedAt
  ) {
    throw new Error(`[board-series] snapshot guard malformed for ${sourceSlug}`)
  }
  return {
    timeframe: timeframe as number,
    id,
    rawObjectId,
    scrapedAt,
  }
}

/** Snapshot every mutable producer input before an authorized transaction opens. */
export function prepareBoardSeriesPublication(
  src: SourceRow,
  seriesByTrader: Map<string, BoardSeriesBlock[]>,
  traderIds: Map<string, number>,
  options: PublishBoardSeriesOptions
): PreparedBoardSeriesPublication {
  const source = Object.freeze({
    currency: src.currency,
    fetch_region: src.fetch_region,
    id: src.id,
    slug: src.slug,
  })
  const preparedRows = prepareBoardSeriesRows(seriesByTrader, traderIds)
  const expectedLatestSnapshots: PreparedBoardSeriesSnapshotExpectation[] = []
  if (preparedRows.rows.length > 0) {
    if (!(options?.expectedLatestSnapshots instanceof Map)) {
      throw new Error(`[board-series] snapshot guard malformed for ${source.slug}`)
    }
    const guardedTimeframes = new Set<number>()
    const guards = Map.prototype.entries.call(options.expectedLatestSnapshots) as IterableIterator<
      [unknown, unknown]
    >
    for (const [timeframe, expected] of guards) {
      const snapshot = snapshotBoardSeriesExpectation(timeframe, expected, source.slug)
      if (guardedTimeframes.has(snapshot.timeframe)) {
        throw new Error(`[board-series] duplicate snapshot guard for ${source.slug}`)
      }
      guardedTimeframes.add(snapshot.timeframe)
      expectedLatestSnapshots.push(snapshot)
    }
    const publishedTimeframes = new Set(preparedRows.rows.map((row) => row.timeframe))
    const missingGuards = [...publishedTimeframes].filter(
      (timeframe) => !guardedTimeframes.has(timeframe)
    )
    if (missingGuards.length > 0) {
      throw new Error(
        `[board-series] snapshot guard missing for ${source.slug}: ` +
          `${missingGuards.sort((a, b) => a - b).join(',')}d`
      )
    }
    const unrelatedGuards = [...guardedTimeframes].filter(
      (timeframe) => !publishedTimeframes.has(timeframe)
    )
    if (unrelatedGuards.length > 0) {
      throw new Error(
        `[board-series] snapshot guard has unrelated timeframe for ${source.slug}: ` +
          `${unrelatedGuards.sort((a, b) => a - b).join(',')}d`
      )
    }
    expectedLatestSnapshots.sort((left, right) => left.timeframe - right.timeframe)
  }

  const expectedSnapshotByTimeframe = new Map(
    expectedLatestSnapshots.map((expected) => [expected.timeframe, expected])
  )
  const exchangeTraderIdsByTraderId = new Map<number, Set<string>>()
  for (const exchangeTraderId of seriesByTrader.keys()) {
    const traderId = traderIds.get(exchangeTraderId)
    if (traderId === undefined || !Number.isSafeInteger(traderId) || traderId <= 0) continue
    const identities = exchangeTraderIdsByTraderId.get(traderId) ?? new Set<string>()
    identities.add(exchangeTraderId)
    exchangeTraderIdsByTraderId.set(traderId, identities)
  }
  const snapshotMembershipsByKey = new Map<string, PreparedBoardSeriesSnapshotMembership>()
  for (const row of preparedRows.rows) {
    const expected = expectedSnapshotByTimeframe.get(row.timeframe)
    if (expected === undefined) {
      throw new Error(`[board-series] snapshot guard missing for ${source.slug}: ${row.timeframe}d`)
    }
    const exchangeTraderIds = exchangeTraderIdsByTraderId.get(row.trader_id)
    if (exchangeTraderIds === undefined || exchangeTraderIds.size !== 1) {
      throw new Error(`[board-series] trader identity is ambiguous for ${source.slug}`)
    }
    const [exchangeTraderId] = exchangeTraderIds
    snapshotMembershipsByKey.set(`${row.trader_id}|${row.timeframe}`, {
      exchange_trader_id: exchangeTraderId,
      trader_id: row.trader_id,
      timeframe: row.timeframe,
      snapshot_id: expected.id,
      raw_object_id: expected.rawObjectId,
    })
  }
  const snapshotMemberships = [...snapshotMembershipsByKey.values()].sort(
    (left, right) => left.trader_id - right.trader_id || left.timeframe - right.timeframe
  )

  // Board-path self-derivation — PURE-DEX only (see publishProfile note +
  // user directive 2026-07-02). CEX gets no self-filled risk ratios: harvest
  // the exchange's real value or leave honest NULL.
  const derivedRiskRows: PreparedBoardSeriesRiskRow[] = []
  if (SELF_DERIVE_RISK_SOURCES.has(source.slug)) {
    const canonicalBlocks = new Map<
      string,
      {
        metrics: Map<string, Array<{ ts: string; value: number }>>
        timeframe: number
        traderId: number
      }
    >()
    for (const row of preparedRows.rows) {
      const key = `${row.trader_id}|${row.timeframe}`
      const group = canonicalBlocks.get(key) ?? {
        metrics: new Map(),
        timeframe: row.timeframe,
        traderId: row.trader_id,
      }
      const points = group.metrics.get(row.metric) ?? []
      points.push({ ts: row.ts, value: row.value })
      group.metrics.set(row.metric, points)
      canonicalBlocks.set(key, group)
    }
    for (const group of canonicalBlocks.values()) {
      const blocks = [...group.metrics].map(([metric, points]) => ({
        timeframe: group.timeframe,
        metric,
        points,
      }))
      const risk = deriveRiskFromBlocks(blocks)
      if (risk && (risk.sharpe !== null || risk.sortino !== null || risk.volatility !== null)) {
        derivedRiskRows.push({ trader_id: group.traderId, timeframe: group.timeframe, ...risk })
      }
    }
  }

  const publication = Object.freeze({
    derivedRiskRows: freezeBoardSeriesRows(derivedRiskRows),
    expectedLatestSnapshots: freezeBoardSeriesRows(expectedLatestSnapshots),
    replacements: freezeBoardSeriesRows(preparedRows.replacements),
    rows: freezeBoardSeriesRows(preparedRows.rows),
    snapshotMemberships: freezeBoardSeriesRows(snapshotMemberships),
    source,
    traders: preparedRows.traders,
  })
  PREPARED_BOARD_SERIES_PUBLICATIONS.add(publication)
  return publication
}

async function publishPreparedBoardSeriesTransactionInternal(
  client: IngestQueryExecutor,
  prepared: PreparedBoardSeriesPublication,
  sourceAuthorityGuard?: LeaderboardSourceAuthorityGuard
): Promise<{ traders: number; points: number }> {
  const {
    derivedRiskRows,
    expectedLatestSnapshots,
    replacements,
    rows,
    snapshotMemberships,
    source,
  } = prepared
  if (rows.length === 0) return { traders: 0, points: 0 }

  // Serialize live Tier-A publication and operator replay for one source.
  // Transaction-scoped lock is safe through PgBouncer transaction mode.
  await lockSourcePublication(client, source.id)
  if (sourceAuthorityGuard !== undefined) await sourceAuthorityGuard(client)

  if (expectedLatestSnapshots.length > 0) {
    const { rows: latestSnapshots } = await client.query<{
      timeframe: number
      id: number
      raw_object_id: number | null
      scraped_at: string
    }>(
      `SELECT DISTINCT ON (timeframe)
              timeframe, id, raw_object_id, scraped_at::text
         FROM arena.leaderboard_snapshots
        WHERE source_id = $1 AND count_check_passed
          AND timeframe = ANY($2::smallint[])
        ORDER BY timeframe, scraped_at DESC, id DESC`,
      [source.id, expectedLatestSnapshots.map((expectation) => expectation.timeframe)]
    )
    const expectedTimeframes = new Set(
      expectedLatestSnapshots.map((expectation) => expectation.timeframe)
    )
    const current = new Map<number, (typeof latestSnapshots)[number]>()
    for (const latest of latestSnapshots) {
      const scrapedAtMs =
        typeof latest.scraped_at === 'string' ? Date.parse(latest.scraped_at) : Number.NaN
      if (
        ![7, 30, 90].includes(latest.timeframe) ||
        !expectedTimeframes.has(latest.timeframe) ||
        !Number.isSafeInteger(latest.id) ||
        latest.id <= 0 ||
        (latest.raw_object_id !== null &&
          (!Number.isSafeInteger(latest.raw_object_id) || latest.raw_object_id <= 0)) ||
        !Number.isFinite(scrapedAtMs) ||
        current.has(latest.timeframe)
      ) {
        throw new Error(`[board-series] latest snapshot contract violation for ${source.slug}`)
      }
      current.set(latest.timeframe, latest)
    }
    for (const expected of expectedLatestSnapshots) {
      const latest = current.get(expected.timeframe)
      const latestAtMs = latest ? Date.parse(latest.scraped_at) : Number.NaN
      const expectedAtMs = Date.parse(expected.scrapedAt)
      const exact =
        latest !== undefined &&
        latest.id === expected.id &&
        latest.raw_object_id === expected.rawObjectId &&
        new Date(latestAtMs).toISOString() === expected.scrapedAt
      if (!exact) {
        const provablyNewer =
          latest !== undefined &&
          latest.id !== expected.id &&
          (latestAtMs > expectedAtMs || (latestAtMs === expectedAtMs && latest.id > expected.id))
        if (provablyNewer) {
          throw new SupersededBoardSeriesPublicationError(source.slug, expected.timeframe)
        }
        throw new Error(`[board-series] stale snapshot for ${source.slug} ${expected.timeframe}d`)
      }
    }
  }

  // A source-level fence is not enough: a malformed traderIds map could point
  // at a different source's trader. Prove and lock every DML target as a member
  // of the exact snapshot guarded above before touching stats or series.
  const chunkSize = 5000
  for (let index = 0; index < snapshotMemberships.length; index += chunkSize) {
    const slice = snapshotMemberships.slice(index, index + chunkSize)
    const membership = await client.query<{
      exchange_trader_id: string
      trader_id: number
      timeframe: number
      snapshot_id: number
    }>(
      `SELECT expected.exchange_trader_id, expected.trader_id,
              expected.timeframe, expected.snapshot_id
         FROM jsonb_to_recordset($1::jsonb) AS expected(
           exchange_trader_id text, trader_id bigint, timeframe int, snapshot_id bigint,
           raw_object_id bigint)
         JOIN arena.leaderboard_snapshots AS guarded_snapshot
           ON guarded_snapshot.id = expected.snapshot_id
          AND guarded_snapshot.source_id = $2
          AND guarded_snapshot.timeframe = expected.timeframe
          AND guarded_snapshot.raw_object_id = expected.raw_object_id
          AND guarded_snapshot.count_check_passed
         JOIN arena.traders AS trader
           ON trader.id = expected.trader_id
          AND trader.source_id = $2
          AND trader.exchange_trader_id = expected.exchange_trader_id
         JOIN arena.leaderboard_entries AS entry
           ON entry.scraped_at = guarded_snapshot.scraped_at
          AND entry.snapshot_id = guarded_snapshot.id
          AND entry.trader_id = expected.trader_id
          AND entry.timeframe = expected.timeframe
        ORDER BY expected.trader_id, expected.timeframe
        FOR SHARE OF guarded_snapshot, trader, entry`,
      [JSON.stringify(slice), source.id]
    )
    const exactMembership =
      membership.rowCount === slice.length &&
      membership.rows.length === slice.length &&
      membership.rows.every(
        (row, offset) =>
          row.exchange_trader_id === slice[offset].exchange_trader_id &&
          row.trader_id === slice[offset].trader_id &&
          row.timeframe === slice[offset].timeframe &&
          row.snapshot_id === slice[offset].snapshot_id
      )
    if (!exactMembership) {
      throw new Error(`[board-series] trader snapshot membership mismatch for ${source.slug}`)
    }
  }

  // Chunk the writes — boards reach thousands of traders × ~30-90 pts each.
  // Match profile publication's trader_stats → series row-lock order. The
  // risk rows were derived from the frozen canonical series plan, so they do
  // not depend on inserting the series rows first.
  for (let index = 0; index < derivedRiskRows.length; index += chunkSize) {
    const slice = derivedRiskRows.slice(index, index + chunkSize)
    await client.query(
      `UPDATE arena.trader_stats ts SET
           sharpe = COALESCE(ts.sharpe, d.sharpe),
           extras = ts.extras
             || CASE WHEN ts.extras ? 'sortino' OR d.sortino IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('sortino', d.sortino) END
             || CASE WHEN ts.extras ? 'volatility' OR d.volatility IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('volatility', d.volatility) END
             || CASE WHEN ts.sharpe IS NOT NULL OR d.sharpe IS NULL THEN '{}'::jsonb
                     ELSE jsonb_build_object('risk_self_derived', true) END
         FROM jsonb_to_recordset($1::jsonb) AS d(
           trader_id bigint, timeframe int, sharpe numeric, sortino numeric, volatility numeric)
         WHERE ts.trader_id = d.trader_id AND ts.timeframe = d.timeframe
           AND (ts.sharpe IS NULL OR NOT (ts.extras ? 'sortino') OR NOT (ts.extras ? 'volatility'))`,
      [JSON.stringify(slice)]
    )
  }

  // Only adapters that explicitly prove a non-empty block is a complete
  // snapshot opt into replacement. Delete both stores inside this same
  // transaction; any later insert/count failure restores the old chart.
  for (let index = 0; index < replacements.length; index += chunkSize) {
    const slice = replacements.slice(index, index + chunkSize)
    const payload = JSON.stringify(slice)
    await client.query(
      `DELETE FROM arena.trader_series_weekly AS series
        USING jsonb_to_recordset($1::jsonb) AS r(
          trader_id bigint, timeframe int, metric text)
        WHERE series.trader_id = r.trader_id
          AND series.timeframe = r.timeframe
          AND series.metric = r.metric`,
      [payload]
    )
    await client.query(
      `DELETE FROM arena.trader_series AS series
        USING jsonb_to_recordset($1::jsonb) AS r(
          trader_id bigint, timeframe int, metric text)
        WHERE series.trader_id = r.trader_id
          AND series.timeframe = r.timeframe
          AND series.metric = r.metric`,
      [payload]
    )
  }
  for (let index = 0; index < rows.length; index += chunkSize) {
    const slice = rows.slice(index, index + chunkSize)
    const result = await client.query(
      `INSERT INTO arena.trader_series (trader_id, timeframe, metric, ts, value, currency)
       SELECT r.trader_id, r.timeframe, r.metric, r.ts::timestamptz, r.value, $2
         FROM jsonb_to_recordset($1::jsonb) AS r(
           trader_id bigint, timeframe int, metric text, ts text, value numeric)
       ON CONFLICT (trader_id, timeframe, metric, ts)
       DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(slice), source.currency]
    )
    if (result.rowCount !== slice.length) {
      throw new Error(
        `[board-series] write count mismatch for ${source.slug}: ` +
          `expected=${slice.length}, actual=${result.rowCount ?? 0}`
      )
    }
  }

  return { traders: prepared.traders, points: rows.length }
}

export async function publishBoardSeriesInTransaction(
  transaction: IngestQueryExecutor,
  prepared: PreparedBoardSeriesPublication,
  sourceAuthorityGuard: LeaderboardSourceAuthorityGuard
): Promise<{ traders: number; points: number }> {
  if (
    typeof sourceAuthorityGuard !== 'function' ||
    !PREPARED_BOARD_SERIES_PUBLICATIONS.has(prepared)
  ) {
    throw new Error('[board-series] fenced publication requires a source authority guard')
  }
  return publishPreparedBoardSeriesTransactionInternal(transaction, prepared, sourceAuthorityGuard)
}

/**
 * Collapse per-order position rows into one net position per (symbol, side).
 * Several sources return the open-orders list rather than netted positions
 * (blofin, btcc, gate), so multiple rows share the (trader, symbol, side)
 * upsert key → "ON CONFLICT cannot affect row a second time". Aggregate: size
 * summed, entry/mark size-weighted, unrealized_pnl summed, leverage = first.
 * Rows without a symbol are dropped (can't key). NULL side is preserved (it is
 * an honest "direction unverified" for CTP-style sources, not a collision).
 */
export function netPositions(positions: ParsedPosition[]): ParsedPosition[] {
  const byKey = new Map<
    string,
    { p: ParsedPosition; size: number; notional: number; markNotional: number; upnl: number | null }
  >()
  for (const p of positions) {
    if (!p.symbol) continue
    const key = `${p.symbol}|${p.side ?? ''}`
    const size = p.size ?? 0
    const agg = byKey.get(key)
    if (!agg) {
      byKey.set(key, {
        p: { ...p },
        size,
        notional: p.entryPrice !== null ? size * p.entryPrice : 0,
        markNotional: p.markPrice !== null ? size * p.markPrice : 0,
        upnl: p.unrealizedPnl,
      })
      continue
    }
    agg.size += size
    if (p.entryPrice !== null) agg.notional += size * p.entryPrice
    if (p.markPrice !== null) agg.markNotional += size * p.markPrice
    if (p.unrealizedPnl !== null) agg.upnl = (agg.upnl ?? 0) + p.unrealizedPnl
    if (agg.p.leverage === null) agg.p.leverage = p.leverage
  }
  return [...byKey.values()].map((a) => ({
    ...a.p,
    size: a.size > 0 ? a.size : a.p.size,
    entryPrice: a.size > 0 && a.notional > 0 ? a.notional / a.size : a.p.entryPrice,
    markPrice: a.size > 0 && a.markNotional > 0 ? a.markNotional / a.size : a.p.markPrice,
    unrealizedPnl: a.upnl,
  }))
}

/**
 * arena.traders.meta key set while the source answers that this trader's open
 * positions are not public (#843). public.arena_records_page hides the stored
 * snapshot (no rows, availability reason `not_public`) while it is present; the
 * snapshot itself is kept, not deleted (owner decision). The next successful
 * publishPositions clears it in the same transaction as the new snapshot.
 */
export const POSITIONS_DECLINED_META_KEY = 'positions_declined_at'

/** Records that the source declined this trader's positions as not public (#843). */
export async function markPositionsDeclined(traderId: number): Promise<void> {
  await getIngestPool().query(
    `UPDATE arena.traders
        SET meta = meta || jsonb_build_object($2::text, now())
      WHERE id = $1`,
    [traderId, POSITIONS_DECLINED_META_KEY]
  )
}

/**
 * Tier-D: fully replace a trader's open-positions snapshot (spec §2.3). A
 * successful publish also clears the not-public marker (#843): the source
 * answered with positions again, so they are shown again.
 */
export async function publishPositions(
  src: SourceRow,
  traderId: number,
  rawPositions: ParsedPosition[],
  asOf: string
): Promise<void> {
  const positions = netPositions(rawPositions)
  const client = await ingestClientConnect()
  try {
    await client.query('BEGIN')
    await client.query(`DELETE FROM arena.positions_current WHERE trader_id = $1`, [traderId])
    await client.query(
      `UPDATE arena.traders SET meta = meta - $2::text WHERE id = $1 AND meta ? $2::text`,
      [traderId, POSITIONS_DECLINED_META_KEY]
    )
    if (positions.length > 0) {
      await client.query(
        `INSERT INTO arena.positions_current
           (trader_id, snapshot_at, as_of, symbol, side, leverage, size,
            entry_price, mark_price, unrealized_pnl, currency, raw)
         SELECT $1, now(), $2, p.symbol, p.side, p.leverage, p.size,
                p.entry_price, p.mark_price, p.unrealized_pnl, $3, p.raw
           FROM jsonb_to_recordset($4::jsonb) AS p(
             symbol text, side text, leverage numeric, size numeric,
             entry_price numeric, mark_price numeric, unrealized_pnl numeric, raw jsonb)
         ON CONFLICT (trader_id, symbol, side) DO UPDATE SET
           snapshot_at = EXCLUDED.snapshot_at, as_of = EXCLUDED.as_of,
           leverage = EXCLUDED.leverage, size = EXCLUDED.size,
           entry_price = EXCLUDED.entry_price, mark_price = EXCLUDED.mark_price,
           unrealized_pnl = EXCLUDED.unrealized_pnl, raw = EXCLUDED.raw`,
        [
          traderId,
          asOf,
          src.currency,
          JSON.stringify(
            positions.map((p) => ({
              symbol: p.symbol,
              side: p.side,
              leverage: p.leverage,
              size: p.size,
              entry_price: p.entryPrice,
              mark_price: p.markPrice,
              unrealized_pnl: p.unrealizedPnl,
              raw: p.raw,
            }))
          ),
        ]
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

type CompatibilityHistoryKind = Exclude<HistoryKind, 'position_history' | 'copiers'>

function assertCompatibilityHistoryKind(
  kind: HistoryKind
): asserts kind is CompatibilityHistoryKind {
  if (kind === 'position_history') {
    throw new Error('[history] position_history requires parser-conservation publication')
  }
  if (kind === 'copiers') {
    throw new Error('[history] copiers require snapshot-receipt publication')
  }
}

async function publishHistoryRowsTransactionInternal(
  client: IngestQueryExecutor,
  src: SourceRow,
  traderId: number,
  kind: HistoryKind,
  rows: ParsedHistoryRow[],
  newCursor: string | null
): Promise<number> {
  assertCompatibilityHistoryKind(kind)
  if (rows.length === 0) return 0
  if (rows.some((row) => row.kind !== kind)) {
    throw new Error(`[history] row kind does not match ${kind}`)
  }
  await ensureHistoryPartitions(client, kind, rows)
  let written = 0

  if (kind === 'orders') {
    const result = await client.query(
      `INSERT INTO arena.order_records
           (trader_id, ts, kind, symbol, side, price, qty, currency, dedupe_hash, raw)
         SELECT $1, r.ts::timestamptz, r.order_kind, r.symbol, r.side, r.price,
                r.qty, $2, r.dedupe_hash, r.raw
           FROM jsonb_to_recordset($3::jsonb) AS r(
             ts text, order_kind text, symbol text, side text, price numeric,
             qty numeric, dedupe_hash text, raw jsonb)
         ON CONFLICT (ts, dedupe_hash) DO NOTHING`,
      [
        traderId,
        src.currency,
        JSON.stringify(
          rows
            .filter((r): r is Extract<ParsedHistoryRow, { kind: 'orders' }> => r.kind === 'orders')
            .map((r) => ({
              ts: r.ts,
              order_kind: r.orderKind,
              symbol: r.symbol,
              side: r.side,
              price: r.price,
              qty: r.qty,
              dedupe_hash: r.dedupeHash,
              raw: r.raw,
            }))
        ),
      ]
    )
    written = result.rowCount ?? 0
  } else if (kind === 'transfers') {
    const result = await client.query(
      `INSERT INTO arena.transfer_history
           (trader_id, ts, direction, asset, amount, currency, dedupe_hash, raw)
         SELECT $1, r.ts::timestamptz, r.direction, r.asset, r.amount, $2,
                r.dedupe_hash, r.raw
           FROM jsonb_to_recordset($3::jsonb) AS r(
             ts text, direction text, asset text, amount numeric,
             dedupe_hash text, raw jsonb)
         ON CONFLICT (ts, dedupe_hash) DO NOTHING`,
      [
        traderId,
        src.currency,
        JSON.stringify(
          rows
            .filter(
              (r): r is Extract<ParsedHistoryRow, { kind: 'transfers' }> => r.kind === 'transfers'
            )
            .map((r) => ({
              ts: r.ts,
              direction: r.direction,
              asset: r.asset,
              amount: r.amount,
              dedupe_hash: r.dedupeHash,
              raw: r.raw,
            }))
        ),
      ]
    )
    written = result.rowCount ?? 0
  }

  if (newCursor !== null) {
    await client.query(
      `INSERT INTO arena.ingest_cursors (trader_id, kind, cursor_value, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (trader_id, kind)
         DO UPDATE SET cursor_value = EXCLUDED.cursor_value, updated_at = now()
         -- Caller checks are not enough: Tier-B and Tier-C can commit out of
         -- order. The database is the final monotonic checkpoint authority.
         WHERE EXCLUDED.cursor_value::timestamptz
               > arena.ingest_cursors.cursor_value::timestamptz`,
      [traderId, kind, newCursor]
    )
  }

  return written
}

/**
 * Query-only compatibility publication for orders and transfers. The caller
 * owns the transaction so RAW, typed rows, and the monotonic cursor may commit
 * or roll back as one unit. Position history and copier snapshots each require
 * their own evidence-bound publisher and are rejected by type and at runtime.
 */
export async function publishHistoryRowsInTransaction(
  transaction: IngestQueryExecutor,
  src: SourceRow,
  traderId: number,
  kind: CompatibilityHistoryKind,
  rows: ParsedHistoryRow[],
  newCursor: string | null
): Promise<number> {
  return publishHistoryRowsTransactionInternal(transaction, src, traderId, kind, rows, newCursor)
}

/**
 * Orders/transfers compatibility publish: idempotent upsert by dedupe_hash +
 * cursor update (spec §2.3 Histories). Returns rows actually written.
 */
export async function publishHistoryRows(
  src: SourceRow,
  traderId: number,
  kind: CompatibilityHistoryKind,
  rows: ParsedHistoryRow[],
  newCursor: string | null
): Promise<number> {
  assertCompatibilityHistoryKind(kind)
  if (rows.length === 0) return 0
  const client = await ingestClientConnect()
  try {
    await client.query('BEGIN')
    const written = await publishHistoryRowsTransactionInternal(
      client,
      src,
      traderId,
      kind,
      rows,
      newCursor
    )
    await client.query('COMMIT')
    return written
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/** Read the stored incremental cursor for (trader, kind). */
export async function getHistoryCursor(
  traderId: number,
  kind: HistoryKind
): Promise<string | null> {
  const { rows } = await getIngestPool().query<{ cursor_value: string }>(
    `SELECT cursor_value FROM arena.ingest_cursors WHERE trader_id = $1 AND kind = $2`,
    [traderId, kind]
  )
  return rows[0]?.cursor_value ?? null
}
