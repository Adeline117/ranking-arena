/**
 * Derived-leaderboard synthesis (spec §1.1-C, §6 derived-board labeling).
 *
 * GENERIC: for any source with timeframes_derived non-empty (btcc_futures
 * 7/90, okx_futures / okx_spot 7/30), synthesize a leaderboard snapshot per
 * derived TF by ranking fresh profile stats for a deterministic eligibility
 * cohort: the de-duplicated top-N membership of every latest PASSED native
 * board. Incidental Tier-C long-tail traffic must never expand or collapse
 * the derived board.
 *
 * Evidence chain (#616, spec §0 — derived values carry provenance, unproven
 * values are NULL): a row is ranked only when the complete Tier-B profile
 * capture cited by arena.trader_stats.profile_evidence_attempt_seq proves its
 * sort metric and every non-NULL roi / pnl, and that capture started inside
 * the derived max age before the board (the same rule
 * arena.record_derived_leaderboard_evidence applies). Every unproven headline
 * is published NULL (win_rate for these sources: no contract attests it).
 * publish.ts records the evidence in the publish transaction; a refusal rolls
 * the whole board back and the last good board stays.
 *
 * Gate (per derived window): the evidence rule applies only where a registered
 * profile capture contract covers the window and the sort metric
 * (profileContractTimeframes). Sources without one (hyperliquid today) keep
 * the pre-#616 board exactly — fresh
 * stats, headlines as stored, no RPC call — and stay untrusted at
 * publication; they switch over automatically once a contract is registered.
 *
 * Deploy order: if the RPC (20261128211446) is not deployed yet, the board is
 * built and published exactly as before (legacy mode, no evidence), with a
 * rate-limited error log, so a worker that ships first does not stop derived
 * boards.
 *
 * Coverage semantics (spec §6): the eligible count is the upstream contract.
 * If fewer than 90% of eligible traders have proven (legacy: fresh) stats,
 * fail closed and keep the last-good derived snapshot. Passing crawls use the
 * eligible count as the count-gate bootstrap and a versioned baseline
 * generation, so the historical all-fresh-stats baseline cannot poison this
 * bounded cohort.
 *
 * Scheduling: scheduler.ts upserts `derive:{slug}` at the Tier-A cadence
 * for every active source with timeframes_derived.
 */

import type { Job } from 'bullmq'
import { getIngestPool } from '@/lib/ingest/db'
import { getSourceBySlug } from '@/lib/ingest/sources'
import {
  getLatestPassedNativeCohort,
  NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS,
} from '@/lib/ingest/native-cohort'
import type { ParsedLeaderboardRow, TraderKind, BotStrategy } from '@/lib/ingest/core/types'
import {
  DerivedLeaderboardEvidenceError,
  derivedLeaderboardEvidenceRpcAvailable,
  publishDerivedLeaderboardSnapshot,
  reportDerivedLeaderboardEvidenceRpcMissing,
  type DerivedEvidenceMetric,
  type DerivedLeaderboardEntryEvidence,
} from '@/lib/ingest/serving/publish'
import {
  getProfileCaptureContract,
  profileCaptureContractSha256,
} from '@/lib/ingest/profile-capture/contract'
import { deriveBoardStatsSql } from './derive-boards-sql'
import type { TierJobData } from '../queues'
import { observationCycleId } from '../observation-cycle'
import { enqueueProfileCoverageBackfill } from '../coverage-backfill'
import {
  assertSourceMatchesConsumedRegion,
  type ConsumedRegionContext,
} from '../consumed-region-context'

/** sources.meta.derived_board_sort → trader_stats column (default roi —
 *  matches the native boards' default sort, spec §9 #6). */
const SORT_COLUMNS: Record<string, DerivedEvidenceMetric> = {
  roi: 'roi',
  pnl: 'pnl',
  win_rate: 'win_rate',
}

/** Stats older than this don't rank: a trader who left the native board
 *  stops being re-crawled, and their stale numbers must age out of the
 *  derived board rather than linger forever. Default 48h covers 2 Tier-B
 *  cycles at the 18h cadence; override via meta.derived_stats_max_age_hours.
 *  arena.record_derived_leaderboard_evidence reads the same value. */
const DEFAULT_MAX_STAT_AGE_HOURS = 48

/** Conservative launch gate: at most 10% of the deterministic cohort may be stale. */
export const DERIVED_MIN_FRESH_COVERAGE_PCT = 90

/**
 * Changing the eligibility contract must change this generation. Count-baseline
 * reads are scoped to the generation stored in snapshot meta, explicitly
 * excluding the old unbounded Tier-C-inflated history.
 */
export const DERIVED_COUNT_BASELINE_GENERATION = 'derived-native-eligibility-v1'

interface StatsRow {
  trader_id: number
  exchange_trader_id: string
  nickname: string | null
  avatar_url_origin: string | null
  wallet_address: string | null
  trader_kind: TraderKind
  bot_strategy: BotStrategy | null
  roi: string | null
  pnl: string | null
  win_rate: string | null
  /** arena.trader_stats.mdd, in percent (staging clears values above 100). */
  mdd: string | null
  as_of: string
  /** Attempt whose capture proves `evidence_metrics` (NULL = unproven). */
  evidence_attempt_seq: number | null
  evidence_metrics: string[] | null
  /** Evidence attempt is complete, of this trader/timeframe/source, started
   *  inside the max age before the board and finished before it. */
  evidence_fresh: boolean
}

interface BoardClockRow {
  board_at: string
  cohort_in_bound: number
}

export interface DeriveBoardResult {
  timeframe: number
  actualCount: number
  passed: boolean
  snapshotId: number
  /**
   * recorded = evidence chain written in the publish transaction;
   * none = evidence mode, but the count gate failed (no entries, nothing to prove);
   * rpc_missing = RPC not deployed, published as before (deploy-order fallback);
   * unproven_legacy = no registered profile capture contract covers this
   * window and sort metric, published as before (untrusted at publication).
   */
  evidence: 'recorded' | 'none' | 'rpc_missing' | 'unproven_legacy'
}

function num(v: string | null): number | null {
  if (v === null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * #1671: sources whose synthesized rows carry the exchange's own drawdown at
 * its 100% display cap, read by that source's board-extras projection
 * (lib/data/serving/board-extras.ts MEXC_DERIVED_EXCHANGE_MDD_RAW_KEY). Only
 * MEXC: the Bitget bot entry guard (20261212213409) refuses a derived row
 * whose raw has any key beyond the four it names.
 */
const EXCHANGE_MDD_RAW_SOURCES: ReadonlySet<string> = new Set(['mexc_futures'])

/** Raw key, never `mdd` (the generic projection reads that as a board value). */
export const DERIVED_EXCHANGE_MDD_RAW_KEY = 'exchange_mdd_pct'

/**
 * The stats drawdown, only when it is at or above 100% (the exchange page
 * shows 100%, the published drawdown is empty). Not a headline, not ranked,
 * not an evidence metric; display only.
 */
function exchangeMddRaw(sourceSlug: string, row: StatsRow): Record<string, number> {
  if (!EXCHANGE_MDD_RAW_SOURCES.has(sourceSlug)) return {}
  const mdd = num(row.mdd)
  return mdd !== null && mdd >= 100 ? { [DERIVED_EXCHANGE_MDD_RAW_KEY]: mdd } : {}
}

function coveragePct(freshCount: number, eligibleCount: number): number {
  return eligibleCount === 0 ? 0 : (freshCount / eligibleCount) * 100
}

/**
 * The proven-row rule (#616). A metric is proven when the row's evidence
 * attempt is fresh (see StatsRow.evidence_fresh) and lists it; the trigger
 * trader_stats_profile_evidence (20261116215328) keeps a metric listed only
 * while the stored value equals the attempt's captured manifest value.
 */
function provenMetrics(row: StatsRow): Set<DerivedEvidenceMetric> {
  const proven = new Set<DerivedEvidenceMetric>()
  if (!row.evidence_fresh || row.evidence_attempt_seq === null) return proven
  for (const metric of row.evidence_metrics ?? []) {
    if (metric === 'roi' || metric === 'pnl' || metric === 'win_rate') proven.add(metric)
  }
  return proven
}

/** Rank only rows whose sort metric and every non-NULL roi / pnl are proven. */
function isProvenDerivedRow(row: StatsRow, sortMetric: DerivedEvidenceMetric): boolean {
  const proven = provenMetrics(row)
  if (!proven.has(sortMetric) || row[sortMetric] === null) return false
  if (row.roi !== null && !proven.has('roi')) return false
  if (row.pnl !== null && !proven.has('pnl')) return false
  return true
}

/** Publish a headline only if proven; unproven values are NULL (spec §0). */
function provenHeadline(
  row: StatsRow,
  metric: DerivedEvidenceMetric,
  proven: Set<DerivedEvidenceMetric>
): number | null {
  return proven.has(metric) ? num(row[metric]) : null
}

/**
 * Derived windows whose sort metric a registered profile capture contract can
 * prove. Same source of truth as Tier-B (tier-b-profiles.ts
 * getProfileCaptureContract): the worker's code registry decides whether an
 * attempt is opened; the ledger start RPC then refuses it unless
 * arena.profile_capture_contracts holds that exact contract and sha256. Both
 * must cover the window and the sort metric, otherwise no row can ever be
 * proven and the window stays on the legacy (unproven) board. Registering a
 * contract later switches the window over automatically.
 */
async function profileContractTimeframes(
  src: { id: number; slug: string },
  derivedTfs: Array<7 | 30 | 90>,
  sortColumn: DerivedEvidenceMetric
): Promise<Set<7 | 30 | 90>> {
  const contract = getProfileCaptureContract(src.slug)
  if (contract === null || contract.metrics[sortColumn] === undefined) return new Set()
  const codeTfs = derivedTfs.filter((tf) => contract.timeframes.includes(tf))
  if (codeTfs.length === 0) return new Set()
  const { rows } = await getIngestPool().query<{ timeframe: number }>(
    `SELECT DISTINCT tf.value AS timeframe
       FROM arena.profile_capture_contracts AS c
       CROSS JOIN LATERAL pg_catalog.unnest(c.timeframes) AS tf(value)
      WHERE c.source_id = $1
        AND c.capture_contract = $2
        AND c.contract_sha256 = $3
        AND $4::text = ANY (c.attestable_metrics)
        AND tf.value = ANY ($5::smallint[])`,
    [src.id, contract.captureContract, profileCaptureContractSha256(contract), sortColumn, codeTfs]
  )
  const registered = new Set(rows.map((row) => Number(row.timeframe)))
  return new Set(codeTfs.filter((tf) => registered.has(tf)))
}

export async function processDeriveBoards(
  job: Job<TierJobData>,
  context: ConsumedRegionContext
): Promise<DeriveBoardResult[]> {
  const src = await getSourceBySlug(job.data.sourceSlug)
  assertSourceMatchesConsumedRegion(src, context)
  if (src.status !== 'active') {
    console.log(`[derive-boards] ${src.slug} is ${src.status} — skipping`)
    return []
  }

  const derivedTfs = src.timeframes_derived.filter(
    (tf): tf is 7 | 30 | 90 => tf === 7 || tf === 30 || tf === 90
  )
  if (derivedTfs.length === 0) return []

  const sortKey =
    typeof src.meta.derived_board_sort === 'string' ? src.meta.derived_board_sort : 'roi'
  const sortColumn = SORT_COLUMNS[sortKey] ?? 'roi'
  const maxAgeHours = Number(src.meta.derived_stats_max_age_hours) || DEFAULT_MAX_STAT_AGE_HOURS
  const cycleId = observationCycleId(job, 'derive', src.slug)
  const nativeCohort = await getLatestPassedNativeCohort(src)
  if (nativeCohort.missingTimeframes.length > 0) {
    console.error(
      `[derive-boards] P0 coverage gate ${src.slug}: missing latest PASSED native ` +
        `board(s) [${nativeCohort.missingTimeframes.map((tf) => `${tf}d`).join(',')}]; ` +
        `required=[${nativeCohort.nativeTimeframes.map((tf) => `${tf}d`).join(',')}]; ` +
        `keeping last good`
    )
    return []
  }

  const eligibleTraderIds = nativeCohort.traders.map((trader) => trader.id)

  if (eligibleTraderIds.length === 0) {
    console.error(
      `[derive-boards] P0 coverage gate ${src.slug}: no eligible traders from latest ` +
        `PASSED native board; keeping last good`
    )
    return []
  }

  // One cohort snapshot per native window, bound to the membership above.
  const cohortSnapshotIds = nativeCohort.foundTimeframes.map(
    (tf) => nativeCohort.snapshotIds[String(tf)]
  )
  if (cohortSnapshotIds.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error(`[derive-boards] ${src.slug}: native cohort returned no snapshot id`)
  }

  // Evidence gate, per derived window: only a window covered by a registered
  // profile capture contract can ever have proven rows. Every other window
  // keeps the pre-#616 board (unproven, untrusted at publication).
  const provenTfs = await profileContractTimeframes(src, derivedTfs, sortColumn)
  const legacyTfs = derivedTfs.filter((tf) => !provenTfs.has(tf))
  if (legacyTfs.length > 0) {
    console.log(
      `[derive-boards] ${src.slug} [${legacyTfs.map((tf) => `${tf}d`).join(',')}]: ` +
        `unproven-legacy (no profile capture contract for ${sortColumn})`
    )
  }
  // Deploy-order fallback: without the evidence RPC, publish as before.
  let rpcAvailable = false
  if (provenTfs.size > 0) {
    rpcAvailable = await derivedLeaderboardEvidenceRpcAvailable()
    if (!rpcAvailable) reportDerivedLeaderboardEvidenceRpcMissing(`${src.slug} derive-boards`)
  }

  const results: DeriveBoardResult[] = []
  let coverageHeld = false
  for (const timeframe of derivedTfs) {
    const evidenceMode = rpcAvailable && provenTfs.has(timeframe)
    // The board time, from the database clock, fixed once: the stats query's
    // freshness cutoff, the snapshot's scraped_at (the RPC measures the
    // capture age against it) and the cohort's 72 h bound all use it.
    const { rows: clockRows } = await getIngestPool().query<BoardClockRow>(
      `SELECT statement_timestamp()::text AS board_at,
              count(*) FILTER (
                WHERE scraped_at <= statement_timestamp()
                  AND scraped_at > statement_timestamp() - make_interval(secs => $2::int)
              )::int AS cohort_in_bound
         FROM arena.leaderboard_snapshots
        WHERE id = ANY($1::bigint[])`,
      [cohortSnapshotIds, NATIVE_COHORT_MAX_SNAPSHOT_AGE_SECONDS]
    )
    const boardAt = clockRows[0]?.board_at
    if (!boardAt) throw new Error(`[derive-boards] ${src.slug}: database clock unavailable`)
    if (evidenceMode && clockRows[0].cohort_in_bound !== cohortSnapshotIds.length) {
      console.error(
        `[derive-boards] P0 coverage gate ${src.slug} ${timeframe}d: native cohort ` +
          `[${cohortSnapshotIds.join(',')}] left the 72 h bound; keeping last good`
      )
      continue
    }

    const { rows } = await getIngestPool().query<StatsRow>(deriveBoardStatsSql(sortColumn), [
      src.id,
      eligibleTraderIds,
      timeframe,
      boardAt,
      maxAgeHours,
    ])

    const ranked = evidenceMode ? rows.filter((row) => isProvenDerivedRow(row, sortColumn)) : rows
    const freshCoveragePct = coveragePct(ranked.length, eligibleTraderIds.length)
    if (freshCoveragePct < DERIVED_MIN_FRESH_COVERAGE_PCT) {
      console.error(
        `[derive-boards] P0 coverage gate ${src.slug} ${timeframe}d: ` +
          (evidenceMode
            ? `proven=${ranked.length}/${eligibleTraderIds.length} (fresh=${rows.length}) `
            : `fresh=${rows.length}/${eligibleTraderIds.length} `) +
          `(${freshCoveragePct.toFixed(1)}%, required>=${DERIVED_MIN_FRESH_COVERAGE_PCT}%); ` +
          `keeping last good`
      )
      coverageHeld = true
      continue
    }

    const evidenceEntries = new Map<string, DerivedLeaderboardEntryEvidence>()
    const parsedRows: ParsedLeaderboardRow[] = ranked.map((row, i) => {
      const base = {
        exchangeTraderId: row.exchange_trader_id,
        rank: i + 1,
        nickname: row.nickname,
        avatarUrlOrigin: row.avatar_url_origin,
        walletAddress: row.wallet_address,
        traderKind: row.trader_kind,
        botStrategy: row.bot_strategy,
      }
      if (!evidenceMode) {
        return {
          ...base,
          headlineRoi: num(row.roi),
          headlinePnl: num(row.pnl),
          headlineWinRate: num(row.win_rate),
          raw: {
            derived: true,
            derived_sort: sortColumn,
            stats_as_of: row.as_of,
            ...exchangeMddRaw(src.slug, row),
          },
        }
      }
      const proven = provenMetrics(row)
      const parsed = {
        ...base,
        headlineRoi: provenHeadline(row, 'roi', proven),
        headlinePnl: provenHeadline(row, 'pnl', proven),
        headlineWinRate: provenHeadline(row, 'win_rate', proven),
        raw: {
          derived: true,
          derived_sort: sortColumn,
          stats_as_of: row.as_of,
          profile_attempt_seq: Number(row.evidence_attempt_seq),
          ...exchangeMddRaw(src.slug, row),
        },
      }
      const metrics: DerivedEvidenceMetric[] = []
      if (parsed.headlinePnl !== null) metrics.push('pnl')
      if (parsed.headlineRoi !== null) metrics.push('roi')
      if (parsed.headlineWinRate !== null) metrics.push('win_rate')
      evidenceEntries.set(row.exchange_trader_id, {
        traderId: Number(row.trader_id),
        profileAttemptSeq: Number(row.evidence_attempt_seq),
        metrics,
      })
      return parsed
    })

    let published: Awaited<ReturnType<typeof publishDerivedLeaderboardSnapshot>>
    try {
      published = await publishDerivedLeaderboardSnapshot({
        src,
        timeframe,
        rows: parsedRows,
        rejects: [],
        expectedCountOverride: eligibleTraderIds.length,
        countBaselineGeneration: DERIVED_COUNT_BASELINE_GENERATION,
        observationCycleId: cycleId ?? undefined,
        scrapedAt: boardAt,
        evidence: evidenceMode
          ? { cohortSnapshotIds, sortMetric: sortColumn, entries: evidenceEntries }
          : null,
      })
    } catch (error) {
      if (!(error instanceof DerivedLeaderboardEvidenceError)) throw error
      // The whole publication rolled back; the last good board stays live.
      console.error(
        `[derive-boards] P0 evidence refused ${src.slug} ${timeframe}d ` +
          `(${parsedRows.length} rows, code=${error.code || 'none'}): ${error.message}; ` +
          `rolled back, keeping last good`
      )
      continue
    }

    const evidence: DeriveBoardResult['evidence'] =
      published.derivedEvidence?.status ??
      (evidenceMode ? 'none' : provenTfs.has(timeframe) ? 'rpc_missing' : 'unproven_legacy')
    console.log(
      `[derive-boards] ${src.slug} ${timeframe}d: ${parsedRows.length} rows, ` +
        `passed=${published.verdict.passed} (baseline=${published.verdict.baselineUsed}) ` +
        `evidence=${evidence}`
    )
    results.push({
      timeframe,
      actualCount: parsedRows.length,
      passed: published.verdict.passed,
      snapshotId: published.snapshotId,
      evidence,
    })
  }
  // #1185: the cohort has members without usable profile values (new on the
  // native board since the last tier-B pass). Ask for them now instead of
  // waiting for the next cadence; one job per source however many windows
  // were held.
  if (coverageHeld && (await enqueueProfileCoverageBackfill(src))) {
    console.log(`[derive-boards] ${src.slug}: requested a profile coverage backfill`)
  }
  return results
}
