/**
 * Transaction-local metric-trust writer for captured Tier-A boards.
 *
 * RAW objects are durably written before this module is called. Everything
 * below runs on the SAME database transaction as the serving snapshot so a
 * trusted success can never leave entries without its run, observations, and
 * immutable artifact references.
 */

import {
  getRegisteredMetricSourceContract,
  type MetricProvenance,
  type RankingMetric,
  type RawEvidenceRole,
  type SourceMetricFieldContract,
} from '../../metric-trust'
import {
  LEADERBOARD_ACQUISITION_MANIFEST_V2_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT,
  LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT,
  parseLeaderboardAcquisitionManifest,
  parseLeaderboardAcquisitionManifestV3,
  parseLeaderboardAcquisitionManifestV4,
  type LeaderboardAcquisitionManifest,
  type LeaderboardAcquisitionManifestV3,
  type LeaderboardAcquisitionManifestV4,
} from '../acquisition-manifest'
import type {
  ParsedLeaderboardRow,
  ParsedMetricFieldSource,
  RankingTimeframe,
  SourceRow,
} from '../core/types'
import {
  assessLeaderboardMetricAuthorities,
  assessLeaderboardNativeWindowRequest,
  type NativeWindowRequestEvidence,
} from '../leaderboard-request-evidence'
import { ledgerOutcomeStatesForManifest } from '../acquisition-attempts'
import type { LeaderboardRawArtifactSetReceipt } from '../raw'
import { strictCanonicalSha256 } from '../strict-canonical-json'
import type { IngestQueryExecutor } from '../db'

const SHA256 = /^[0-9a-f]{64}$/
const PROVIDER_PROVENANCE = new Set<MetricProvenance>(['source_reported', 'source_normalized'])

/**
 * Rows per statement for observation / artifact writes (#689). One statement
 * per publication grew with board size (hyperliquid: ~94k observations) on a
 * 2 GB database; chunks run in the caller's transaction.
 */
export const METRIC_TRUST_WRITE_CHUNK = 5_000

export function metricTrustChunks<T>(rows: readonly T[], size = METRIC_TRUST_WRITE_CHUNK): T[][] {
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new Error(`[metric-trust] bad chunk size ${size}`)
  const out: T[][] = []
  for (let index = 0; index < rows.length; index += size) out.push(rows.slice(index, index + size))
  return out
}

export interface LeaderboardMetricTrustBundle {
  sourceRunId: string
  manifest: LeaderboardMetricTrustManifest
  artifacts: LeaderboardRawArtifactSetReceipt
}

/**
 * Attempt evidence for a canonical snapshot whose ranking metrics remain
 * untrusted. V4 is deliberately excluded from LeaderboardMetricTrustBundle:
 * proving capture completeness must never promote partition-local bot ranks
 * or headline metrics into metric authority.
 */
export interface LeaderboardAttemptBoundV4Bundle {
  sourceRunId: string
  manifest: LeaderboardAcquisitionManifestV4
  artifacts: LeaderboardRawArtifactSetReceipt
}

export type LeaderboardMetricTrustManifest =
  | LeaderboardAcquisitionManifest
  | LeaderboardAcquisitionManifestV3

export interface PrepareLeaderboardMetricTrustInput {
  src: SourceRow
  timeframe: RankingTimeframe
  rows: ParsedLeaderboardRow[]
  rejectedRowCount: number
  bundle: LeaderboardMetricTrustBundle
}

export interface PrepareLeaderboardAttemptBoundV4EvidenceInput {
  src: SourceRow
  timeframe: RankingTimeframe
  rows: ParsedLeaderboardRow[]
  rejectedRowCount: number
  bundle: LeaderboardAttemptBoundV4Bundle
}

export interface PreparedLeaderboardMetricTrust {
  src: SourceRow
  timeframe: RankingTimeframe
  rows: ParsedLeaderboardRow[]
  manifest: LeaderboardMetricTrustManifest
  sourceRunId: string
  artifacts: LeaderboardRawArtifactSetReceipt
  sourceAsOf: string
  windowStart: string
  nativeWindowEvidence: NativeWindowRequestEvidence
  expectedFields: SourceMetricFieldContract[]
}

export interface PreparedLeaderboardAttemptBoundV4Evidence {
  src: SourceRow
  timeframe: RankingTimeframe
  rows: ParsedLeaderboardRow[]
  manifest: LeaderboardAcquisitionManifestV4
  sourceRunId: string
  artifacts: LeaderboardRawArtifactSetReceipt
}

type PreparedLeaderboardEvidence =
  | PreparedLeaderboardMetricTrust
  | PreparedLeaderboardAttemptBoundV4Evidence

export type PreparedAttemptBoundLeaderboardEvidence =
  | (Omit<PreparedLeaderboardMetricTrust, 'manifest'> & {
      manifest: LeaderboardAcquisitionManifestV3
    })
  | PreparedLeaderboardAttemptBoundV4Evidence

export interface MetricTrustSnapshotContext {
  snapshotId: number
  snapshotScrapedAt: string
  traderIds: Map<string, number>
  /** Rows per write statement; tests only (default METRIC_TRUST_WRITE_CHUNK). */
  writeChunk?: number
}

export interface MetricTrustWriteReceipt {
  sourceRunId: string
  observationsWritten: number
  artifactRefsWritten: number
}

export interface ExistingTrustedPublication {
  snapshotId: number
  scrapedAt: string
  expectedCount: number | null
  actualCount: number
  baselineUsed: number | null
  traderIds: Map<string, number>
  trust: MetricTrustWriteReceipt & { replayed: true }
}

interface MetricContractRow {
  id: string
  contract_version: string
  metric: RankingMetric
  field_path: string
  provenance: MetricProvenance
  methodology_version: string
  metric_set_id: string
  timeframes: number[]
  value_unit: string
  currencies: string[]
  required_raw_roles: RawEvidenceRole[]
  source_payload_scope: string
  max_freshness_ms: string
  max_window_end_lag_ms: string
  allow_derived_population: boolean
}

interface ObservationInput {
  contract_id: string
  trader_id: number
  exchange_trader_id: string
  value: number | null
  quality: 'complete' | 'unknown'
  history_state: 'source_owned'
  price_state: 'source_owned'
  cost_basis_state: 'source_owned'
  population_state: 'verified' | 'unknown'
  window_state: 'verified' | 'unknown'
  unit_state: 'verified'
  freshness_state: 'verified' | 'unknown'
  blocking_reasons: Array<{ code: string; state: 'unknown' }>
  source_as_of: string
  window_start: string
  window_end: string
  source_page_ordinal: number | null
}

interface InsertedObservationRow {
  id: string
  contract_id: string
  trader_id: string
}

interface ExistingRunRow {
  source_id: number
  timeframe: number
  snapshot_id: string
  snapshot_scraped_at: string
  population_raw_object_id: string
  manifest_raw_object_id: string
  started_at: string
  completed_at: string
  reported_population: number | null
  fetched_population: number
  caller_limited: boolean
  acquisition_state: string
  population_state: string
  expected_count: number | null
  actual_count: number
  baseline_used: number | null
  count_check_passed: boolean
  is_derived: boolean
  snapshot_raw_object_id: string | null
  current_snapshot_source_id: number
  current_snapshot_timeframe: number
  current_snapshot_scraped_at: string
  population_content_hash: string
  population_quarantined: boolean
  population_source_run_id: string | null
  population_role: string | null
  population_meta: unknown
  manifest_content_hash: string
  manifest_quarantined: boolean
  manifest_source_run_id: string | null
  manifest_role: string | null
  manifest_meta: unknown
}

interface ExistingEntryRow {
  trader_id: string
  trader_source_id: number
  exchange_trader_id: string
  timeframe: number
  scraped_at: string
  rank: number
  headline_roi: string | null
  headline_pnl: string | null
  headline_win_rate: string | null
  currency: string
}

interface ExistingObservationRow {
  id: string
  contract_id: string
  trader_id: string
  exchange_trader_id: string
  value: string | null
  quality: string
  history_state: string
  price_state: string
  cost_basis_state: string
  population_state: string
  window_state: string
  unit_state: string
  freshness_state: string
  blocking_reasons: unknown
  source_as_of: string
  valid_until: string
  window_start: string
  window_end: string
  source_page_ordinal: string | null
}

interface ExistingArtifactRow {
  observation_id: string
  role: RawEvidenceRole
  raw_object_id: string
  content_hash: string
}

function publicationError(detail: string): Error {
  return new Error(`[metric-trust-publish] ${detail}`)
}

function assertPreparedManifestIntegrity(
  prepared: Pick<PreparedLeaderboardEvidence, 'manifest' | 'sourceRunId'>
): void {
  if (strictCanonicalSha256(prepared.manifest) !== prepared.sourceRunId) {
    throw publicationError('prepared manifest changed after source-run verification')
  }
}

function parseLeaderboardMetricTrustManifest(raw: unknown): LeaderboardMetricTrustManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw publicationError('acquisition manifest is not an object')
  }
  const dataContract = (raw as Record<string, unknown>).data_contract
  if (dataContract === LEADERBOARD_ACQUISITION_MANIFEST_V2_CONTRACT) {
    return parseLeaderboardAcquisitionManifest(raw)
  }
  if (dataContract === LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT) {
    return parseLeaderboardAcquisitionManifestV3(raw)
  }
  throw publicationError('unsupported acquisition manifest contract')
}

/** Runtime-compatible deep snapshot for JSON-shaped ingestion values. */
export function snapshotLeaderboardTrustValue<T>(value: T): T {
  const seen = new WeakSet<object>()
  const clone = (current: unknown): unknown => {
    if (current === null || typeof current !== 'object') return current
    if (seen.has(current)) throw publicationError('trusted input contains a cyclic value')
    seen.add(current)
    if (Array.isArray(current)) {
      const output = current.map(clone)
      seen.delete(current)
      return output
    }
    const prototype = Object.getPrototypeOf(current)
    if (prototype !== Object.prototype && prototype !== null) {
      throw publicationError('trusted input must contain only plain JSON-shaped objects')
    }
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(current)) output[key] = clone(child)
    seen.delete(current)
    return output
  }
  return clone(value) as T
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw publicationError(`${label} must be a positive safe integer`)
  }
}

function canonicalTimestamp(value: string, label: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) throw publicationError(`${label} must be an ISO timestamp`)
  return new Date(timestamp).toISOString()
}

function timeframeKey(timeframe: RankingTimeframe): '7D' | '30D' | '90D' {
  return `${timeframe}D` as '7D' | '30D' | '90D'
}

function registeredPopulationFields(
  src: Pick<SourceRow, 'slug' | 'currency'>,
  timeframe: RankingTimeframe
): SourceMetricFieldContract[] {
  return (getRegisteredMetricSourceContract(src.slug)?.fields ?? []).filter(
    (field) =>
      field.sourcePayloadScope === 'population_snapshot' &&
      field.windowKeys.includes(timeframeKey(timeframe)) &&
      field.currencies.includes(src.currency as never)
  )
}

/**
 * Whether this source/window/currency has a reviewed population contract.
 * Captured sources without one must stay on the legacy publication path; they
 * cannot create a zero-observation run that looks trusted.
 */
export function hasRegisteredLeaderboardMetricTrust(
  src: Pick<SourceRow, 'slug' | 'currency'>,
  timeframe: RankingTimeframe
): boolean {
  return registeredPopulationFields(src, timeframe).length > 0
}

/**
 * The tightest reviewed freshness bound for this source/window/currency, or
 * null without a reviewed population contract. Publication rejects evidence
 * older than any field's bound, so a replay older than this cannot publish.
 */
export function registeredLeaderboardMetricMaxFreshnessMs(
  src: Pick<SourceRow, 'slug' | 'currency'>,
  timeframe: RankingTimeframe
): number | null {
  const fields = registeredPopulationFields(src, timeframe)
  if (fields.length === 0) return null
  return Math.min(...fields.map((field) => field.maxFreshnessMs))
}

function sorted<T extends string | number>(values: readonly T[]): T[] {
  return [...values].sort((a, b) => String(a).localeCompare(String(b)))
}

function fieldKey(field: {
  metric: string
  fieldPath?: string
  field_path?: string
  provenance: string
  methodologyVersion?: string
  methodology_version?: string
}): string {
  return [
    field.metric,
    field.fieldPath ?? field.field_path,
    field.provenance,
    field.methodologyVersion ?? field.methodology_version,
  ].join('\u0000')
}

function reportedPopulation(manifest: LeaderboardMetricTrustManifest): number | null {
  const report = manifest.population.reports.population
  return report.state === 'consistent' ? report.value : null
}

function metricValue(row: ParsedLeaderboardRow, metric: RankingMetric): number | null {
  switch (metric) {
    case 'roi':
      return row.headlineRoi
    case 'pnl':
      return row.headlinePnl
    case 'win_rate':
      return row.headlineWinRate
    case 'mdd':
      return row.headlineMdd ?? null
    case 'sharpe':
      return row.headlineSharpe ?? null
  }
}

function sameNumeric(actual: string | number | null, expected: number | null): boolean {
  if (actual === null || expected === null) return actual === null && expected === null
  const numeric = Number(actual)
  return Number.isFinite(numeric) && numeric === expected
}

function sameTimestamp(actual: string, expected: string): boolean {
  return canonicalTimestamp(actual, 'database timestamp') === expected
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

function sameJson(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(parseJson(actual)) === JSON.stringify(expected)
}

function hasCanonicalRawIntegrity(value: unknown): boolean {
  const parsed = parseJson(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
  const integrity = (parsed as Record<string, unknown>).raw_integrity
  return (
    !!integrity &&
    typeof integrity === 'object' &&
    !Array.isArray(integrity) &&
    (integrity as Record<string, unknown>).hash_algorithm === 'sha256' &&
    (integrity as Record<string, unknown>).hash_scope === 'json_utf8'
  )
}

/**
 * Snapshot and verify a V4 capture proof before any authorized transaction is
 * opened. This preparation establishes capture authority only; it does not
 * inspect or create metric-source contracts and cannot produce observations.
 */
export function prepareLeaderboardAttemptBoundV4Evidence(
  input: PrepareLeaderboardAttemptBoundV4EvidenceInput
): PreparedLeaderboardAttemptBoundV4Evidence {
  const src = snapshotLeaderboardTrustValue(input.src)
  const rows = snapshotLeaderboardTrustValue(input.rows)
  const timeframe = input.timeframe
  const rejectedRowCount = input.rejectedRowCount
  const bundle = {
    sourceRunId: input.bundle.sourceRunId,
    manifest: input.bundle.manifest,
    artifacts: {
      sourcePayload: { ...input.bundle.artifacts.sourcePayload },
      populationManifest: { ...input.bundle.artifacts.populationManifest },
    },
  }

  assertPositiveSafeInteger(src.id, 'source id')
  if (!Number.isSafeInteger(rejectedRowCount) || rejectedRowCount < 0) {
    throw publicationError('rejected row count must be a non-negative safe integer')
  }
  if (!SHA256.test(bundle.sourceRunId)) {
    throw publicationError('source run id must be a lowercase SHA-256 digest')
  }
  if (
    !bundle.manifest ||
    typeof bundle.manifest !== 'object' ||
    bundle.manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
  ) {
    throw publicationError('attempt-bound canonical publication requires a v4 manifest')
  }
  const manifest = parseLeaderboardAcquisitionManifestV4(bundle.manifest)
  if (strictCanonicalSha256(manifest) !== bundle.sourceRunId) {
    throw publicationError('source run id does not match the canonical manifest')
  }
  if (
    manifest.source.id !== src.id ||
    manifest.source.slug !== src.slug ||
    manifest.source.adapter_slug !== src.adapter_slug ||
    manifest.timeframe !== timeframe
  ) {
    throw publicationError('manifest source or timeframe does not match publication input')
  }
  if (
    manifest.capture_evidence_state !== 'verified' ||
    manifest.assessment.acquisition_state !== 'complete' ||
    manifest.assessment.population_state !== 'verified' ||
    manifest.caller_limited ||
    manifest.safety_limited
  ) {
    throw publicationError('canonical publication requires a complete verified uncapped capture')
  }
  if (
    manifest.population.accepted_population !== rows.length ||
    manifest.population.rejected_row_count !== rejectedRowCount
  ) {
    throw publicationError('manifest accepted/rejected counts do not match staged rows')
  }
  if (manifest.source_pages.length === 0) {
    throw publicationError('complete capture must contain source page evidence')
  }

  const exchangeIds = rows.map((row) => row.exchangeTraderId)
  if (exchangeIds.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
    throw publicationError('ranked row has an empty exchange trader id')
  }
  if (new Set(exchangeIds).size !== exchangeIds.length) {
    throw publicationError('ranked rows contain duplicate exchange trader ids')
  }

  assertPositiveSafeInteger(bundle.artifacts.sourcePayload.id, 'source payload RAW id')
  assertPositiveSafeInteger(bundle.artifacts.populationManifest.id, 'manifest RAW id')
  if (bundle.artifacts.sourcePayload.id === bundle.artifacts.populationManifest.id) {
    throw publicationError('population payload and manifest must use distinct RAW pointers')
  }
  if (!SHA256.test(bundle.artifacts.sourcePayload.contentHash)) {
    throw publicationError('source payload RAW hash must be SHA-256')
  }
  if (bundle.artifacts.populationManifest.contentHash !== bundle.sourceRunId) {
    throw publicationError('manifest RAW hash must equal source run id')
  }
  if (
    bundle.artifacts.sourcePayload.storagePath.trim().length === 0 ||
    bundle.artifacts.populationManifest.storagePath.trim().length === 0
  ) {
    throw publicationError('attempt-bound RAW storage paths must be non-empty')
  }

  return {
    src,
    timeframe,
    rows,
    manifest,
    sourceRunId: bundle.sourceRunId,
    artifacts: bundle.artifacts,
  }
}

export function prepareLeaderboardMetricTrust(
  input: PrepareLeaderboardMetricTrustInput
): PreparedLeaderboardMetricTrust {
  // Freeze every value read after the publisher's first await. Callers retain
  // references to adapter rows and source metadata; a concurrent mutation must
  // not race the database transaction into certifying different bytes.
  const src = snapshotLeaderboardTrustValue(input.src)
  const rows = snapshotLeaderboardTrustValue(input.rows)
  const timeframe = input.timeframe
  const rejectedRowCount = input.rejectedRowCount
  const bundle = {
    sourceRunId: input.bundle.sourceRunId,
    manifest: input.bundle.manifest,
    artifacts: {
      sourcePayload: { ...input.bundle.artifacts.sourcePayload },
      populationManifest: { ...input.bundle.artifacts.populationManifest },
    },
  }
  assertPositiveSafeInteger(src.id, 'source id')
  if (!Number.isSafeInteger(rejectedRowCount) || rejectedRowCount < 0) {
    throw publicationError('rejected row count must be a non-negative safe integer')
  }
  if (!SHA256.test(bundle.sourceRunId)) {
    throw publicationError('source run id must be a lowercase SHA-256 digest')
  }
  const manifest = parseLeaderboardMetricTrustManifest(bundle.manifest)
  if (strictCanonicalSha256(manifest) !== bundle.sourceRunId) {
    throw publicationError('source run id does not match the canonical manifest')
  }
  if (
    manifest.source.id !== src.id ||
    manifest.source.slug !== src.slug ||
    manifest.source.adapter_slug !== src.adapter_slug ||
    manifest.timeframe !== timeframe
  ) {
    throw publicationError('manifest source or timeframe does not match publication input')
  }
  if (
    manifest.capture_evidence_state !== 'verified' ||
    manifest.assessment.acquisition_state !== 'complete' ||
    manifest.assessment.population_state !== 'verified' ||
    manifest.caller_limited ||
    manifest.safety_limited
  ) {
    throw publicationError('trusted publication requires a complete verified uncapped capture')
  }
  if (
    manifest.population.accepted_population !== rows.length ||
    manifest.population.rejected_row_count !== rejectedRowCount
  ) {
    throw publicationError('manifest accepted/rejected counts do not match staged rows')
  }
  if (manifest.source_pages.length === 0) {
    throw publicationError('complete capture must contain source page evidence')
  }

  assertPositiveSafeInteger(bundle.artifacts.sourcePayload.id, 'source payload RAW id')
  assertPositiveSafeInteger(bundle.artifacts.populationManifest.id, 'manifest RAW id')
  if (bundle.artifacts.sourcePayload.id === bundle.artifacts.populationManifest.id) {
    throw publicationError('population payload and manifest must use distinct RAW pointers')
  }
  if (!SHA256.test(bundle.artifacts.sourcePayload.contentHash)) {
    throw publicationError('source payload RAW hash must be SHA-256')
  }
  if (bundle.artifacts.populationManifest.contentHash !== bundle.sourceRunId) {
    throw publicationError('manifest RAW hash must equal source run id')
  }

  const startedAt = canonicalTimestamp(manifest.started_at, 'manifest started_at')
  const completedAt = canonicalTimestamp(manifest.completed_at, 'manifest completed_at')
  if (Date.parse(startedAt) > Date.parse(completedAt)) {
    throw publicationError('manifest acquisition interval is inverted')
  }
  const sourceAsOf = manifest.source_pages
    .map((sourcePage) => canonicalTimestamp(sourcePage.fetched_at, 'source page fetched_at'))
    .sort()[0]
  // Diagnostic estimate only. Fetch time cannot attest when the provider
  // computed its native-period aggregate, so observations remain window-unknown.
  const windowStart = new Date(
    Date.parse(sourceAsOf) - timeframe * 24 * 60 * 60 * 1000
  ).toISOString()

  const exchangeIds = rows.map((row) => row.exchangeTraderId)
  if (exchangeIds.some((id) => id.trim().length === 0)) {
    throw publicationError('ranked row has an empty exchange trader id')
  }
  if (new Set(exchangeIds).size !== exchangeIds.length) {
    throw publicationError('ranked rows contain duplicate exchange trader ids')
  }
  for (const row of rows) {
    for (const metric of ['roi', 'pnl', 'win_rate', 'mdd', 'sharpe'] as const) {
      const value = metricValue(row, metric)
      if (value !== null && !Number.isFinite(value)) {
        throw publicationError(`${metric} is non-finite for ${row.exchangeTraderId}`)
      }
    }
  }

  const expectedFields = registeredPopulationFields(src, timeframe)
  if (expectedFields.length === 0) {
    throw publicationError(
      `no registered population metric contracts for ${src.slug} ${timeframe}D ${src.currency}`
    )
  }
  for (const field of expectedFields) {
    if (!PROVIDER_PROVENANCE.has(field.provenance)) {
      throw publicationError(
        `population publisher cannot self-certify ${field.provenance} field ${field.fieldPath}`
      )
    }
  }
  const nativeWindowEvidence = assessLeaderboardNativeWindowRequest(manifest)

  return {
    src,
    timeframe,
    rows,
    manifest,
    sourceRunId: bundle.sourceRunId,
    artifacts: bundle.artifacts,
    sourceAsOf,
    windowStart,
    nativeWindowEvidence,
    expectedFields,
  }
}

/**
 * The source's current population contracts: active rows of a version that
 * has no retirement (arena.metric_source_contract_retirements). Every current
 * row is returned, so two unretired versions surface as drift below.
 */
export const CURRENT_METRIC_CONTRACTS_SQL = `SELECT contract.id::text AS id,
            contract.contract_version,
            contract.metric,
            contract.field_path,
            contract.provenance,
            contract.methodology_version,
            contract.metric_set_id,
            contract.timeframes,
            contract.value_unit,
            contract.currencies,
            contract.required_raw_roles,
            contract.source_payload_scope,
            ((EXTRACT(EPOCH FROM contract.max_freshness) * 1000)::bigint)::text
              AS max_freshness_ms,
            ((EXTRACT(EPOCH FROM contract.max_window_end_lag) * 1000)::bigint)::text
              AS max_window_end_lag_ms,
            contract.allow_derived_population
       FROM arena.metric_source_contracts AS contract
      WHERE contract.source_id = $1
        AND contract.active
        AND NOT EXISTS (
          SELECT 1
            FROM arena.metric_source_contract_retirements AS retirement
           WHERE retirement.source_id = contract.source_id
             AND retirement.contract_version = contract.contract_version
        )
        AND contract.source_payload_scope = 'population_snapshot'
        AND $2::smallint = ANY(contract.timeframes)
        AND $3::text = ANY(contract.currencies)
      ORDER BY contract.metric, contract.field_path, contract.provenance,
               contract.methodology_version`

async function loadMetricContracts(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardMetricTrust
): Promise<MetricContractRow[]> {
  const { rows } = await client.query<MetricContractRow>(CURRENT_METRIC_CONTRACTS_SQL, [
    prepared.src.id,
    prepared.timeframe,
    prepared.src.currency,
  ])

  const expectedByKey = new Map(prepared.expectedFields.map((field) => [fieldKey(field), field]))
  const actualByKey = new Map(rows.map((field) => [fieldKey(field), field]))
  if (rows.length !== actualByKey.size || expectedByKey.size !== actualByKey.size) {
    throw publicationError(
      `code/database contract drift: expected ${expectedByKey.size}, found ${actualByKey.size}`
    )
  }
  for (const [key, expected] of expectedByKey) {
    const actual = actualByKey.get(key)
    if (
      !actual ||
      actual.contract_version !== getRegisteredMetricSourceContract(prepared.src.slug)?.version ||
      actual.metric_set_id !== expected.metricSetId ||
      actual.value_unit !== expected.valueUnit ||
      actual.source_payload_scope !== expected.sourcePayloadScope ||
      Number(actual.max_freshness_ms) !== expected.maxFreshnessMs ||
      Number(actual.max_window_end_lag_ms) !== expected.maxWindowEndLagMs ||
      JSON.stringify(sorted(actual.timeframes)) !==
        JSON.stringify(sorted(expected.windowKeys.map((window) => Number(window.slice(0, -1))))) ||
      JSON.stringify(sorted(actual.currencies)) !== JSON.stringify(sorted(expected.currencies)) ||
      JSON.stringify(sorted(actual.required_raw_roles)) !==
        JSON.stringify(sorted(expected.requiredRawRoles)) ||
      actual.allow_derived_population
    ) {
      throw publicationError(
        `code/database contract drift for ${expected.metric}:${expected.fieldPath}`
      )
    }
  }
  return rows
}

function buildObservationInputs(
  prepared: PreparedLeaderboardMetricTrust,
  context: MetricTrustSnapshotContext,
  contracts: MetricContractRow[]
): ObservationInput[] {
  assertPreparedManifestIntegrity(prepared)
  const observations: ObservationInput[] = []
  const authorities = assessLeaderboardMetricAuthorities(prepared.manifest)
  const pushBlockingReason = (
    reasons: ObservationInput['blocking_reasons'],
    code: string
  ): void => {
    if (!reasons.some((reason) => reason.code === code)) {
      reasons.push({ code, state: 'unknown' })
    }
  }
  for (const row of prepared.rows) {
    const traderId = context.traderIds.get(row.exchangeTraderId)
    if (!traderId) {
      throw publicationError(`missing trader id for ${row.exchangeTraderId}`)
    }
    const claimedSourcePageOrdinals = Object.values(row.headlineMetricSources ?? {}).flatMap(
      (claim) => (claim?.sourcePageOrdinal === undefined ? [] : [claim.sourcePageOrdinal])
    )
    const sourcePageLineageConflict = new Set(claimedSourcePageOrdinals).size > 1
    for (const contract of contracts) {
      const value = metricValue(row, contract.metric)
      const claim = row.headlineMetricSources?.[contract.metric]
      const lineage = assessMetricLineage(prepared, claim, contract.field_path)
      let sourceAsOf = prepared.sourceAsOf
      let windowStart = prepared.windowStart
      let sourcePageOrdinal: number | null = null
      let freshnessVerified = false
      const blockingReasons: ObservationInput['blocking_reasons'] = []
      if (value === null) pushBlockingReason(blockingReasons, 'value_unknown')
      if (lineage.state === 'unknown') {
        pushBlockingReason(blockingReasons, lineage.code)
      } else if (sourcePageLineageConflict) {
        pushBlockingReason(blockingReasons, 'source_page_lineage_conflict')
      } else {
        sourceAsOf = lineage.sourceAsOf
        // The schema requires nominal bounds even while window_state is
        // unknown. Page fetch time proves capture timing only; it does not
        // attest the provider's native-period aggregate boundary.
        windowStart = new Date(
          Date.parse(sourceAsOf) - prepared.timeframe * 24 * 60 * 60 * 1000
        ).toISOString()
        sourcePageOrdinal = lineage.sourcePageOrdinal
        freshnessVerified = true
      }
      for (const diagnostic of authorities.diagnostics) {
        pushBlockingReason(blockingReasons, diagnostic)
      }
      // Request-body evidence can prove the requested 7D/30D/90D label, but
      // it cannot prove the provider's computed_at/start/end boundary. Keep
      // this publisher shadow-only until a distinct boundary authority exists.
      pushBlockingReason(blockingReasons, 'native_window_boundary_unverified')
      observations.push({
        contract_id: contract.id,
        trader_id: traderId,
        exchange_trader_id: row.exchangeTraderId,
        value,
        quality: 'unknown',
        history_state: 'source_owned',
        price_state: 'source_owned',
        cost_basis_state: 'source_owned',
        population_state: authorities.population.state,
        window_state: 'unknown',
        unit_state: 'verified',
        freshness_state: freshnessVerified ? 'verified' : 'unknown',
        blocking_reasons: blockingReasons,
        source_as_of: sourceAsOf,
        window_start: windowStart,
        window_end: sourceAsOf,
        source_page_ordinal: sourcePageOrdinal,
      })
    }
  }
  return observations
}

type MetricLineageAssessment =
  | { state: 'verified'; sourceAsOf: string; sourcePageOrdinal: number }
  | {
      state: 'unknown'
      code:
        | 'field_lineage_unknown'
        | 'field_lineage_mismatch'
        | 'source_page_lineage_unknown'
        | 'source_page_lineage_mismatch'
    }

function assessMetricLineage(
  prepared: PreparedLeaderboardMetricTrust,
  claim: ParsedMetricFieldSource | undefined,
  expectedFieldPath: string
): MetricLineageAssessment {
  if (!claim) return { state: 'unknown', code: 'field_lineage_unknown' }
  if (claim.fieldPath !== expectedFieldPath) {
    return { state: 'unknown', code: 'field_lineage_mismatch' }
  }
  if (claim.sourcePageOrdinal === undefined) {
    return { state: 'unknown', code: 'source_page_lineage_unknown' }
  }

  const transformation = prepared.manifest.parser_input.transformation
  if (transformation.kind !== 'identity_projection') {
    return { state: 'unknown', code: 'source_page_lineage_unknown' }
  }

  const ordinal = claim.sourcePageOrdinal
  if (!Number.isSafeInteger(ordinal) || Object.is(ordinal, -0) || ordinal < 1) {
    return { state: 'unknown', code: 'source_page_lineage_mismatch' }
  }
  const sourcePage = prepared.manifest.source_pages[ordinal - 1]
  if (
    !transformation.source_page_ordinals.includes(ordinal) ||
    sourcePage?.ordinal !== ordinal ||
    sourcePage.stored_page_index !== ordinal
  ) {
    return { state: 'unknown', code: 'source_page_lineage_mismatch' }
  }
  return {
    state: 'verified',
    sourceAsOf: canonicalTimestamp(sourcePage.fetched_at, 'source page fetched_at'),
    sourcePageOrdinal: ordinal,
  }
}

function rawRefForRole(
  prepared: PreparedLeaderboardMetricTrust,
  role: RawEvidenceRole
): { raw_object_id: number; content_hash: string } | null {
  if (role === 'source_payload') {
    return {
      raw_object_id: prepared.artifacts.sourcePayload.id,
      content_hash: prepared.artifacts.sourcePayload.contentHash,
    }
  }
  if (role === 'population_manifest') {
    return {
      raw_object_id: prepared.artifacts.populationManifest.id,
      content_hash: prepared.artifacts.populationManifest.contentHash,
    }
  }
  return null
}

/**
 * An attempt-bound manifest can publish only after the append-only acquisition
 * ledger has recorded the exact terminal outcome for the same attempt and RAW
 * pair. V3 uses this as its final metric-trust fence; V4 uses the same evidence
 * comparison without entering metric trust.
 * This query runs on the publisher's transaction client, so a missing,
 * unfinished, or differently-bound attempt rolls the whole publication back.
 * The v2 path remains unchanged while its workers are still live.
 */
async function assertAttemptBoundAcquisitionOutcome(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardEvidence,
  failureDetail = 'attempt-bound trusted publication requires one exact complete acquisition outcome'
): Promise<void> {
  assertPreparedManifestIntegrity(prepared)
  const manifest = prepared.manifest
  if (
    manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT &&
    manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
  ) {
    return
  }

  const populationReport = manifest.population.reports.population
  const pageCountReport = manifest.population.reports.page_count
  // Total mode: one 'complete' outcome. Exhausted mode: the truthful
  // population-unknown outcome plus its recorded exhaustion proof.
  const ledger = ledgerOutcomeStatesForManifest(manifest)
  if (ledger.terminalState !== 'complete' && !ledger.exhaustionVerified) {
    throw publicationError(failureDetail)
  }
  const expected = {
    attempt_id: manifest.acquisition_attempt.attempt_id,
    attempt_seq: manifest.acquisition_attempt.attempt_seq,
    binding_contract: manifest.acquisition_attempt.binding_contract,
    capture_contract: manifest.data_contract,
    source_id: prepared.src.id,
    source_slug: prepared.src.slug,
    adapter_slug: prepared.src.adapter_slug,
    timeframe: prepared.timeframe,
    observation_cycle_id: manifest.observation_cycle_id,
    runner_git_sha: manifest.runner_git_sha,
    started_at: manifest.started_at,
    completed_at: manifest.completed_at,
    terminal_state: ledger.terminalState,
    acquisition_state: ledger.acquisitionState,
    population_state: ledger.populationState,
    reason_code: ledger.reasonCode,
    exhausted: ledger.exhaustionVerified,
    capture_evidence_state: manifest.capture_evidence_state,
    termination_reason: manifest.termination_reason,
    source_run_id: prepared.sourceRunId,
    source_payload_raw_object_id: prepared.artifacts.sourcePayload.id,
    source_payload_content_hash: prepared.artifacts.sourcePayload.contentHash,
    source_payload_storage_path: prepared.artifacts.sourcePayload.storagePath,
    manifest_raw_object_id: prepared.artifacts.populationManifest.id,
    manifest_content_hash: prepared.artifacts.populationManifest.contentHash,
    manifest_storage_path: prepared.artifacts.populationManifest.storagePath,
    reported_population: populationReport.state === 'consistent' ? populationReport.value : null,
    population_report_state: populationReport.state,
    source_page_count: manifest.source_pages.length,
    reported_page_count: pageCountReport.state === 'consistent' ? pageCountReport.value : null,
    page_count_report_state: pageCountReport.state,
    observed_population: manifest.population.observed_row_count,
    accepted_population: manifest.population.accepted_population,
    rejected_row_count: manifest.population.rejected_row_count,
    deduplicated_row_count: manifest.population.deduplicated_row_count,
    caller_limited: manifest.caller_limited,
    safety_limited: manifest.safety_limited,
  }

  const { rows } = await client.query<{ attempt_seq: string }>(
    `WITH expected AS (
       SELECT *
         FROM jsonb_to_record($1::jsonb) AS binding(
           attempt_id uuid,
           attempt_seq bigint,
           binding_contract text,
           capture_contract text,
           source_id smallint,
           source_slug text,
           adapter_slug text,
           timeframe smallint,
           observation_cycle_id text,
           runner_git_sha text,
           started_at timestamptz,
           completed_at timestamptz,
           terminal_state text,
           acquisition_state text,
           population_state text,
           reason_code text,
           exhausted boolean,
           capture_evidence_state text,
           termination_reason text,
           source_run_id text,
           source_payload_raw_object_id bigint,
           source_payload_content_hash text,
           source_payload_storage_path text,
           manifest_raw_object_id bigint,
           manifest_content_hash text,
           manifest_storage_path text,
           reported_population integer,
           population_report_state text,
           source_page_count integer,
           reported_page_count integer,
           page_count_report_state text,
           observed_population integer,
           accepted_population integer,
           rejected_row_count integer,
           deduplicated_row_count integer,
           caller_limited boolean,
           safety_limited boolean
         )
     )
     SELECT terminal.attempt_seq::text AS attempt_seq
       FROM expected
       JOIN arena.latest_terminal_leaderboard_acquisitions AS terminal
         ON terminal.source_id = expected.source_id
        AND terminal.timeframe = expected.timeframe
      WHERE terminal.attempt_id = expected.attempt_id
        AND terminal.attempt_seq = expected.attempt_seq
        AND terminal.source_slug = expected.source_slug
        AND terminal.adapter_slug = expected.adapter_slug
        AND terminal.capture_contract = expected.capture_contract
        AND terminal.attempt_binding_contract = expected.binding_contract
        AND terminal.observation_cycle_id IS NOT DISTINCT FROM expected.observation_cycle_id
        AND terminal.runner_git_sha IS NOT DISTINCT FROM expected.runner_git_sha
        AND terminal.recorded_started_at = expected.started_at
        AND terminal.terminal_state = expected.terminal_state
        AND terminal.acquisition_state = expected.acquisition_state
        AND terminal.population_state = expected.population_state
        AND terminal.capture_evidence_state = expected.capture_evidence_state
        AND terminal.termination_reason = expected.termination_reason
        AND terminal.capture_started_at = expected.started_at
        AND terminal.capture_completed_at = expected.completed_at
        AND terminal.source_run_id = expected.source_run_id
        AND terminal.source_payload_raw_object_id = expected.source_payload_raw_object_id
        AND terminal.source_payload_content_hash = expected.source_payload_content_hash
        AND terminal.source_payload_storage_path = expected.source_payload_storage_path
        AND terminal.manifest_raw_object_id = expected.manifest_raw_object_id
        AND terminal.manifest_content_hash = expected.manifest_content_hash
        AND terminal.manifest_storage_path = expected.manifest_storage_path
        AND terminal.reported_population IS NOT DISTINCT FROM expected.reported_population
        AND terminal.population_report_state = expected.population_report_state
        AND terminal.source_page_count = expected.source_page_count
        AND terminal.reported_page_count IS NOT DISTINCT FROM expected.reported_page_count
        AND terminal.page_count_report_state = expected.page_count_report_state
        AND terminal.observed_population = expected.observed_population
        AND terminal.accepted_population = expected.accepted_population
        AND terminal.rejected_row_count = expected.rejected_row_count
        AND terminal.deduplicated_row_count = expected.deduplicated_row_count
        AND terminal.caller_limited = expected.caller_limited
        AND terminal.safety_limited = expected.safety_limited
        AND terminal.diagnostic_raw_object_id IS NULL
        AND terminal.failure_stage IS NULL
        AND terminal.reason_code IS NOT DISTINCT FROM expected.reason_code
        AND (
          NOT expected.exhausted
          OR EXISTS (
            SELECT 1
              FROM arena.leaderboard_acquisition_exhaustion_evidence AS evidence
             WHERE evidence.attempt_seq = terminal.attempt_seq
               AND evidence.source_run_id = terminal.source_run_id
          )
        )`,
    [JSON.stringify(expected)]
  )

  if (rows.length !== 1) {
    throw publicationError(failureDetail)
  }
}

/**
 * Final commit fence for an attempt-bound trusted publication.
 *
 * The acquisition start path uses this exact source/window advisory-lock key
 * when allocating attempt_seq. Taking it only after the serving and trust
 * writes are ready keeps the critical section short. The exact terminal check
 * must run after the lock and the caller must issue no further mutable work
 * before COMMIT. Legacy v2 publications deliberately remain query-free here.
 */
export async function fenceAttemptBoundLeaderboardPublicationCommit(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardMetricTrust
): Promise<void> {
  assertPreparedManifestIntegrity(prepared)
  if (prepared.manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT) return

  await client.query(
    `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))`,
    [`arena.leaderboard-acquisition-source:${prepared.src.id}:${prepared.timeframe}`]
  )
  await assertAttemptBoundAcquisitionOutcome(client, prepared)
}

/**
 * Final transaction fence shared by attempt-bound V3 and V4 evidence.
 *
 * Unlike the backwards-compatible trusted wrapper above, this API fails
 * closed for every non-attempt contract. Callers must perform no mutable work
 * after it and must commit through the same transaction owner.
 */
export async function fenceAttemptBoundLeaderboardEvidencePublicationCommit(
  client: IngestQueryExecutor,
  prepared: PreparedAttemptBoundLeaderboardEvidence
): Promise<void> {
  assertPreparedManifestIntegrity(prepared)
  if (
    prepared.manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V3_CONTRACT &&
    prepared.manifest.data_contract !== LEADERBOARD_ACQUISITION_MANIFEST_V4_CONTRACT
  ) {
    throw publicationError('attempt-bound publication requires a supported acquisition contract')
  }

  await client.query(
    `SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))`,
    [`arena.leaderboard-acquisition-source:${prepared.src.id}:${prepared.timeframe}`]
  )
  await assertAttemptBoundAcquisitionOutcome(
    client,
    prepared,
    'attempt-bound publication requires one exact complete acquisition outcome'
  )
}

export async function writeLeaderboardMetricTrust(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardMetricTrust,
  context: MetricTrustSnapshotContext
): Promise<MetricTrustWriteReceipt> {
  const manifest = prepared.manifest
  await assertAttemptBoundAcquisitionOutcome(client, prepared)
  const run = await client.query(
    `INSERT INTO arena.metric_trust_runs
       (source_run_id, source_id, timeframe, snapshot_id, snapshot_scraped_at,
        population_raw_object_id, manifest_raw_object_id, started_at, completed_at,
        reported_population, fetched_population, caller_limited,
        acquisition_state, population_state)
     VALUES
       ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      prepared.sourceRunId,
      prepared.src.id,
      prepared.timeframe,
      context.snapshotId,
      context.snapshotScrapedAt,
      prepared.artifacts.sourcePayload.id,
      prepared.artifacts.populationManifest.id,
      manifest.started_at,
      manifest.completed_at,
      reportedPopulation(manifest),
      manifest.population.accepted_population,
      manifest.caller_limited,
      manifest.assessment.acquisition_state,
      manifest.assessment.population_state,
    ]
  )
  if (run.rowCount !== 1) throw publicationError('metric trust run insert count mismatch')

  const contracts = await loadMetricContracts(client, prepared)
  const observationInputs = buildObservationInputs(prepared, context, contracts)
  if (observationInputs.length === 0) {
    return { sourceRunId: prepared.sourceRunId, observationsWritten: 0, artifactRefsWritten: 0 }
  }

  for (const contract of contracts) {
    for (const role of contract.required_raw_roles) {
      if (!rawRefForRole(prepared, role)) {
        throw publicationError(
          `required RAW role ${role} is unavailable for ${contract.field_path}`
        )
      }
    }
  }

  // Bounded statements (#689): the AFTER STATEMENT lineage check validates
  // that every inserted observation belongs to its run's parser pages, which
  // holds for each chunk exactly when it holds for the whole set.
  const inserted: { rows: InsertedObservationRow[] } = { rows: [] }
  for (const chunk of metricTrustChunks(observationInputs, context.writeChunk)) {
    const written = await client.query<InsertedObservationRow>(
      `INSERT INTO arena.metric_trust_observations
       (contract_id, trader_id, source_id, snapshot_id, snapshot_scraped_at,
        source_run_id, source_contract_version, timeframe, metric, field_path,
        provenance, methodology_version, value, value_unit, currency,
        source_as_of, valid_until, window_start, window_end, quality,
        history_state, price_state, cost_basis_state, population_state,
        window_state, unit_state, freshness_state, blocking_reasons,
        source_page_ordinal)
     SELECT contract.id,
            input.trader_id,
            $2,
            $3,
            $4,
            $5,
            contract.contract_version,
            $6,
            contract.metric,
            contract.field_path,
            contract.provenance,
            contract.methodology_version,
            input.value,
            contract.value_unit,
            $7,
            input.source_as_of,
            input.source_as_of + contract.max_freshness,
            input.window_start,
            input.window_end,
            input.quality,
            input.history_state,
            input.price_state,
            input.cost_basis_state,
            input.population_state,
            input.window_state,
            input.unit_state,
            input.freshness_state,
            input.blocking_reasons,
            input.source_page_ordinal
       FROM jsonb_to_recordset($1::jsonb) AS input(
         contract_id bigint,
         trader_id bigint,
         value numeric,
         quality text,
         history_state text,
         price_state text,
         cost_basis_state text,
         population_state text,
         window_state text,
         unit_state text,
         freshness_state text,
         blocking_reasons jsonb,
         source_as_of timestamptz,
         window_start timestamptz,
         window_end timestamptz,
         source_page_ordinal integer
       )
       JOIN arena.metric_source_contracts AS contract
         ON contract.id = input.contract_id
     RETURNING id::text AS id, contract_id::text AS contract_id, trader_id::text AS trader_id`,
      [
        JSON.stringify(chunk),
        prepared.src.id,
        context.snapshotId,
        context.snapshotScrapedAt,
        prepared.sourceRunId,
        prepared.timeframe,
        prepared.src.currency,
      ]
    )
    if (written.rowCount !== chunk.length || written.rows.length !== chunk.length) {
      throw publicationError('metric observation insert count mismatch')
    }
    inserted.rows.push(...written.rows)
  }
  if (inserted.rows.length !== observationInputs.length) {
    throw publicationError('metric observation insert count mismatch')
  }
  const expectedObservationKeys = new Set(
    observationInputs.map((row) => `${row.contract_id}:${row.trader_id}`)
  )
  const insertedObservationKeys = new Set(
    inserted.rows.map((row) => `${row.contract_id}:${row.trader_id}`)
  )
  if (
    expectedObservationKeys.size !== insertedObservationKeys.size ||
    [...expectedObservationKeys].some((key) => !insertedObservationKeys.has(key))
  ) {
    throw publicationError('metric observation receipts do not match requested rows')
  }

  const contractsById = new Map(contracts.map((contract) => [contract.id, contract]))
  const artifactInputs = inserted.rows.flatMap((observation) => {
    const contract = contractsById.get(observation.contract_id)
    if (!contract) throw publicationError(`unknown inserted contract ${observation.contract_id}`)
    return contract.required_raw_roles.map((role) => {
      const raw = rawRefForRole(prepared, role)
      if (!raw) throw publicationError(`required RAW role ${role} disappeared during publication`)
      return { observation_id: observation.id, role, ...raw }
    })
  })
  // Same bound: the AFTER STATEMENT raw-integrity check requires every
  // referenced RAW to carry its integrity metadata, which holds per chunk.
  const artifacts: { rows: ExistingArtifactRow[] } = { rows: [] }
  for (const chunk of metricTrustChunks(artifactInputs, context.writeChunk)) {
    const written = await client.query<ExistingArtifactRow>(
      `INSERT INTO arena.metric_trust_artifacts
       (observation_id, role, raw_object_id, content_hash)
     SELECT observation_id, role, raw_object_id, content_hash
       FROM jsonb_to_recordset($1::jsonb) AS input(
         observation_id bigint,
         role text,
         raw_object_id bigint,
         content_hash text
       )
     RETURNING observation_id::text AS observation_id,
               role,
               raw_object_id::text AS raw_object_id,
               content_hash`,
      [JSON.stringify(chunk)]
    )
    if (written.rowCount !== chunk.length || written.rows.length !== chunk.length) {
      throw publicationError('metric artifact insert count mismatch')
    }
    artifacts.rows.push(...written.rows)
  }
  if (artifacts.rows.length !== artifactInputs.length) {
    throw publicationError('metric artifact insert count mismatch')
  }
  const expectedArtifactKeys = new Set(
    artifactInputs.map(
      (row) => `${row.observation_id}:${row.role}:${row.raw_object_id}:${row.content_hash}`
    )
  )
  const insertedArtifactKeys = new Set(
    artifacts.rows.map(
      (row) => `${row.observation_id}:${row.role}:${row.raw_object_id}:${row.content_hash}`
    )
  )
  if (
    expectedArtifactKeys.size !== insertedArtifactKeys.size ||
    [...expectedArtifactKeys].some((key) => !insertedArtifactKeys.has(key))
  ) {
    throw publicationError('metric artifact receipts do not match requested references')
  }

  return {
    sourceRunId: prepared.sourceRunId,
    observationsWritten: observationInputs.length,
    artifactRefsWritten: artifactInputs.length,
  }
}

/**
 * Return an existing, byte-bound successful publication only after checking
 * every serving row, observation, and artifact reference. Used both before a
 * retry writes and after an uncertain COMMIT response.
 */
export async function reconcileLeaderboardMetricTrust(
  client: IngestQueryExecutor,
  prepared: PreparedLeaderboardMetricTrust
): Promise<ExistingTrustedPublication | null> {
  assertPreparedManifestIntegrity(prepared)
  const runResult = await client.query<ExistingRunRow>(
    `SELECT run.source_id,
            run.timeframe,
            run.snapshot_id::text AS snapshot_id,
            run.snapshot_scraped_at::text AS snapshot_scraped_at,
            run.population_raw_object_id::text AS population_raw_object_id,
            run.manifest_raw_object_id::text AS manifest_raw_object_id,
            run.started_at::text AS started_at,
            run.completed_at::text AS completed_at,
            run.reported_population,
            run.fetched_population,
            run.caller_limited,
            run.acquisition_state,
            run.population_state,
            snapshot.expected_count,
            snapshot.actual_count,
            snapshot.baseline_used,
            snapshot.count_check_passed,
            snapshot.is_derived,
            snapshot.raw_object_id::text AS snapshot_raw_object_id,
            snapshot.source_id AS current_snapshot_source_id,
            snapshot.timeframe AS current_snapshot_timeframe,
            snapshot.scraped_at::text AS current_snapshot_scraped_at,
            population.content_hash AS population_content_hash,
            population.quarantined AS population_quarantined,
            population.source_run_id AS population_source_run_id,
            population.trust_artifact_role AS population_role,
            population.meta AS population_meta,
            manifest.content_hash AS manifest_content_hash,
            manifest.quarantined AS manifest_quarantined,
            manifest.source_run_id AS manifest_source_run_id,
            manifest.trust_artifact_role AS manifest_role,
            manifest.meta AS manifest_meta
       FROM arena.metric_trust_runs AS run
       JOIN arena.leaderboard_snapshots AS snapshot ON snapshot.id = run.snapshot_id
       JOIN arena.raw_objects AS population ON population.id = run.population_raw_object_id
       JOIN arena.raw_objects AS manifest ON manifest.id = run.manifest_raw_object_id
      WHERE run.source_run_id = $1`,
    [prepared.sourceRunId]
  )
  if (runResult.rows.length === 0) return null
  if (runResult.rows.length !== 1)
    throw publicationError('source run resolved to multiple snapshots')
  await assertAttemptBoundAcquisitionOutcome(client, prepared)
  const run = runResult.rows[0]
  const manifest = prepared.manifest
  if (
    run.source_id !== prepared.src.id ||
    run.timeframe !== prepared.timeframe ||
    Number(run.population_raw_object_id) !== prepared.artifacts.sourcePayload.id ||
    Number(run.manifest_raw_object_id) !== prepared.artifacts.populationManifest.id ||
    Number(run.snapshot_raw_object_id) !== prepared.artifacts.sourcePayload.id ||
    run.current_snapshot_source_id !== prepared.src.id ||
    run.current_snapshot_timeframe !== prepared.timeframe ||
    !sameTimestamp(run.current_snapshot_scraped_at, manifest.completed_at) ||
    !sameTimestamp(run.started_at, manifest.started_at) ||
    !sameTimestamp(run.completed_at, manifest.completed_at) ||
    !sameTimestamp(run.snapshot_scraped_at, manifest.completed_at) ||
    run.reported_population !== reportedPopulation(manifest) ||
    run.fetched_population !== prepared.rows.length ||
    run.caller_limited !== manifest.caller_limited ||
    run.acquisition_state !== manifest.assessment.acquisition_state ||
    run.population_state !== manifest.assessment.population_state ||
    run.actual_count !== prepared.rows.length ||
    !run.count_check_passed ||
    run.is_derived ||
    run.population_content_hash !== prepared.artifacts.sourcePayload.contentHash ||
    run.population_quarantined ||
    run.population_source_run_id !== prepared.sourceRunId ||
    run.population_role !== 'source_payload' ||
    !hasCanonicalRawIntegrity(run.population_meta) ||
    run.manifest_content_hash !== prepared.sourceRunId ||
    run.manifest_quarantined ||
    run.manifest_source_run_id !== prepared.sourceRunId ||
    run.manifest_role !== 'population_manifest' ||
    !hasCanonicalRawIntegrity(run.manifest_meta)
  ) {
    throw publicationError('existing source run does not exactly match the requested publication')
  }

  const snapshotId = Number(run.snapshot_id)
  assertPositiveSafeInteger(snapshotId, 'existing snapshot id')
  const entries = await client.query<ExistingEntryRow>(
    `SELECT trader.id::text AS trader_id,
            trader.source_id AS trader_source_id,
            trader.exchange_trader_id,
            entry.timeframe,
            entry.scraped_at::text AS scraped_at,
            entry.rank,
            entry.headline_roi::text AS headline_roi,
            entry.headline_pnl::text AS headline_pnl,
            entry.headline_win_rate::text AS headline_win_rate,
            entry.currency
       FROM arena.leaderboard_entries AS entry
       JOIN arena.traders AS trader ON trader.id = entry.trader_id
      WHERE entry.snapshot_id = $1
      ORDER BY trader.exchange_trader_id`,
    [snapshotId]
  )
  if (entries.rows.length !== prepared.rows.length) {
    throw publicationError('existing snapshot entry count does not match requested rows')
  }
  const inputByExchangeId = new Map(
    prepared.rows.map((row) => [row.exchangeTraderId, row] as const)
  )
  const traderIds = new Map<string, number>()
  for (const entry of entries.rows) {
    const expected = inputByExchangeId.get(entry.exchange_trader_id)
    const traderId = Number(entry.trader_id)
    if (
      !expected ||
      !Number.isSafeInteger(traderId) ||
      traderId <= 0 ||
      entry.trader_source_id !== prepared.src.id ||
      entry.timeframe !== prepared.timeframe ||
      !sameTimestamp(entry.scraped_at, manifest.completed_at) ||
      entry.rank !== expected.rank ||
      !sameNumeric(entry.headline_roi, expected.headlineRoi) ||
      !sameNumeric(entry.headline_pnl, expected.headlinePnl) ||
      !sameNumeric(entry.headline_win_rate, expected.headlineWinRate) ||
      entry.currency !== prepared.src.currency
    ) {
      throw publicationError(`existing entry mismatch for ${entry.exchange_trader_id}`)
    }
    traderIds.set(entry.exchange_trader_id, traderId)
  }

  const contracts = await loadMetricContracts(client, prepared)
  const context = {
    snapshotId,
    snapshotScrapedAt: canonicalTimestamp(run.snapshot_scraped_at, 'snapshot scraped_at'),
    traderIds,
  }
  const expectedObservations = buildObservationInputs(prepared, context, contracts)
  const observations = await client.query<ExistingObservationRow>(
    `SELECT observation.id::text AS id,
            observation.contract_id::text AS contract_id,
            observation.trader_id::text AS trader_id,
            trader.exchange_trader_id,
            observation.value::text AS value,
            observation.quality,
            observation.history_state,
            observation.price_state,
            observation.cost_basis_state,
            observation.population_state,
            observation.window_state,
            observation.unit_state,
            observation.freshness_state,
            observation.blocking_reasons,
            observation.source_as_of::text AS source_as_of,
            observation.valid_until::text AS valid_until,
            observation.window_start::text AS window_start,
            observation.window_end::text AS window_end,
            observation.source_page_ordinal::text AS source_page_ordinal
       FROM arena.metric_trust_observations AS observation
       JOIN arena.traders AS trader ON trader.id = observation.trader_id
      WHERE observation.snapshot_id = $1
      ORDER BY observation.contract_id, observation.trader_id`,
    [snapshotId]
  )
  if (observations.rows.length !== expectedObservations.length) {
    throw publicationError('existing metric observation count mismatch')
  }
  const expectedByObservationKey = new Map(
    expectedObservations.map((observation) => [
      `${observation.contract_id}:${observation.trader_id}`,
      observation,
    ])
  )
  const contractsById = new Map(contracts.map((contract) => [contract.id, contract]))
  const observationIds = new Set<string>()
  for (const observation of observations.rows) {
    const expected = expectedByObservationKey.get(
      `${observation.contract_id}:${observation.trader_id}`
    )
    const contract = contractsById.get(observation.contract_id)
    if (!expected || !contract || expected.exchange_trader_id !== observation.exchange_trader_id) {
      throw publicationError('existing metric observation identity mismatch')
    }
    const validUntil = new Date(
      Date.parse(expected.source_as_of) + Number(contract.max_freshness_ms)
    ).toISOString()
    if (
      !sameNumeric(observation.value, expected.value) ||
      observation.quality !== expected.quality ||
      observation.history_state !== expected.history_state ||
      observation.price_state !== expected.price_state ||
      observation.cost_basis_state !== expected.cost_basis_state ||
      observation.population_state !== expected.population_state ||
      observation.window_state !== expected.window_state ||
      observation.unit_state !== expected.unit_state ||
      observation.freshness_state !== expected.freshness_state ||
      !sameJson(observation.blocking_reasons, expected.blocking_reasons) ||
      !sameTimestamp(observation.source_as_of, expected.source_as_of) ||
      !sameTimestamp(observation.valid_until, validUntil) ||
      !sameTimestamp(observation.window_start, expected.window_start) ||
      !sameTimestamp(observation.window_end, expected.window_end) ||
      !sameNumeric(observation.source_page_ordinal, expected.source_page_ordinal)
    ) {
      throw publicationError(
        `existing metric observation mismatch for ${observation.exchange_trader_id}`
      )
    }
    observationIds.add(observation.id)
  }

  const artifactRows =
    observationIds.size === 0
      ? []
      : (
          await client.query<ExistingArtifactRow>(
            `SELECT observation_id::text AS observation_id,
                    role,
                    raw_object_id::text AS raw_object_id,
                    content_hash
               FROM arena.metric_trust_artifacts
              WHERE observation_id = ANY($1::bigint[])
              ORDER BY observation_id, role, raw_object_id`,
            [[...observationIds]]
          )
        ).rows
  const expectedArtifacts = observations.rows.flatMap((observation) => {
    const contract = contractsById.get(observation.contract_id)
    if (!contract) throw publicationError('existing observation references an unknown contract')
    return contract.required_raw_roles.map((role) => {
      const raw = rawRefForRole(prepared, role)
      if (!raw) throw publicationError(`required RAW role ${role} is unavailable during replay`)
      return `${observation.id}:${role}:${raw.raw_object_id}:${raw.content_hash}`
    })
  })
  const actualArtifacts = artifactRows.map(
    (artifact) =>
      `${artifact.observation_id}:${artifact.role}:${artifact.raw_object_id}:${artifact.content_hash}`
  )
  const sortedExpectedArtifacts = sorted(expectedArtifacts)
  const sortedActualArtifacts = sorted(actualArtifacts)
  if (
    sortedExpectedArtifacts.length !== sortedActualArtifacts.length ||
    sortedExpectedArtifacts.some((value, index) => value !== sortedActualArtifacts[index])
  ) {
    throw publicationError('existing metric artifact references do not match requested evidence')
  }

  return {
    snapshotId,
    scrapedAt: canonicalTimestamp(run.snapshot_scraped_at, 'snapshot scraped_at'),
    expectedCount: run.expected_count,
    actualCount: run.actual_count,
    baselineUsed: run.baseline_used,
    traderIds,
    trust: {
      sourceRunId: prepared.sourceRunId,
      observationsWritten: expectedObservations.length,
      artifactRefsWritten: expectedArtifacts.length,
      replayed: true,
    },
  }
}
