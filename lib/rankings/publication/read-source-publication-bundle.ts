import type { PublicationRpcClient } from './rpc-client'
import type { Period } from '@/lib/utils/arena-score'
import { mapArenaScoreRowToTraderRow } from './arena-score-row-mapper'
import { decodeColumnarScoreBundle } from './columnar-score-bundle'
import {
  DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
  parseSourcePublicationEvidence,
  type ParsedSourcePublicationEvidence,
  type SourcePublicationScoreRow,
} from './source-publication-evidence'
import type { TraderRow } from './trader-row'

export const SOURCE_PUBLICATION_PER_ALIAS_LIMIT = 1000
export const SOURCE_PUBLICATION_RPC_TIMEOUT_MS = 30_000
/** Score rows as column arrays (20261127103322); decoded before the strict parse. */
export const SOURCE_PUBLICATION_BUNDLE_RPC = 'arena_score_inputs_publish_bundle_columnar_json'

export type SourcePublicationBundleReaderErrorCode =
  | 'invalid_option'
  | 'rpc_error'
  | 'rpc_null'
  | 'rpc_timeout'
  /** A segmented read did not cover the bundle (see read-segmented-publication-bundle.ts). */
  | 'segment_incomplete'
  /** A segmented read was not inside one REPEATABLE READ READ ONLY snapshot. */
  | 'snapshot_required'

export class SourcePublicationBundleReaderError extends Error {
  constructor(
    public readonly code: SourcePublicationBundleReaderErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'SourcePublicationBundleReaderError'
  }
}

export interface ReadSourcePublicationBundleOptions {
  perAliasLimit?: number
  maxAgeHours?: number
  timeoutMs?: number
  now?: Date
}

export interface ReadSourcePublicationBundleDependencies {
  mapScoreRow?: (row: SourcePublicationScoreRow) => TraderRow
}

export interface ReadSourcePublicationBundleResult {
  evidence: ParsedSourcePublicationEvidence
  traderRows: TraderRow[]
  freshRowCounts: Map<string, number>
  /**
   * Where the read's time went: until the RPC returned (database execution
   * plus receiving and decoding the result), and the evidence parsing and row
   * mapping after it.
   */
  timings: { queryMs: number; parseMs: number }
}

export interface RpcEnvelope {
  data?: unknown
  error?: unknown
}

export interface AbortableRpcQuery extends PromiseLike<RpcEnvelope> {
  abortSignal?: (signal: AbortSignal) => PromiseLike<RpcEnvelope>
}

type SourcePublicationRpcClient = PublicationRpcClient

function fail(code: SourcePublicationBundleReaderErrorCode, message: string): never {
  throw new SourcePublicationBundleReaderError(code, message)
}
export { fail as failSourcePublicationRead }

export function requirePositiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail('invalid_option', `${label} must be a positive safe integer`)
  }
  return value
}

export function describeRpcError(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error)
  const record = error as Record<string, unknown>
  const message = typeof record.message === 'string' ? record.message : 'unknown RPC error'
  const code = typeof record.code === 'string' ? record.code : 'unknown'
  return `${message} (code=${code})`
}

function callPublicationBundleRpc(
  supabase: SourcePublicationRpcClient,
  window: Period,
  perAliasLimit: number,
  maxAgeHours: number
): AbortableRpcQuery {
  return callPublicationRpc(supabase, window, SOURCE_PUBLICATION_BUNDLE_RPC, {
    p_window: window,
    p_per_platform_limit: perAliasLimit,
    p_max_age_hours: maxAgeHours,
  })
}

/** Start one publication RPC (any of the bundle reads) and return its awaitable query. */
export function callPublicationRpc(
  supabase: SourcePublicationRpcClient,
  window: Period,
  rpcName: string,
  args: Record<string, unknown>
): AbortableRpcQuery {
  const rpc = Reflect.get(supabase, 'rpc')
  if (typeof rpc !== 'function') {
    fail('rpc_error', `[${window}] Supabase client has no RPC function`)
  }

  const query: unknown = Reflect.apply(rpc, supabase, [rpcName, args])
  if (!query || typeof query !== 'object') {
    fail('rpc_error', `[${window}] publication RPC returned no query`)
  }

  const then = Reflect.get(query, 'then')
  const abortSignal = Reflect.get(query, 'abortSignal')
  if (typeof then !== 'function' && typeof abortSignal !== 'function') {
    fail('rpc_error', `[${window}] publication RPC returned a non-awaitable query`)
  }
  return query as AbortableRpcQuery
}

export async function runRpcWithTimeout(
  query: AbortableRpcQuery,
  timeoutMs: number,
  window: Period,
  rpcName: string = SOURCE_PUBLICATION_BUNDLE_RPC
): Promise<RpcEnvelope> {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(new Error('source publication RPC deadline exceeded'))
    }, timeoutMs)
  })

  try {
    const abortableQuery =
      typeof query.abortSignal === 'function' ? query.abortSignal(controller.signal) : query
    return await Promise.race([Promise.resolve(abortableQuery), timeout])
  } catch (error) {
    if (timedOut) {
      return fail('rpc_timeout', `[${window}] ${rpcName} timed out after ${timeoutMs}ms`)
    }
    return fail(
      'rpc_error',
      `[${window}] ${rpcName} transport failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Read and fully validate one immutable publication bundle before projecting
 * any row into compute's temporary TraderRow representation. This module is
 * intentionally not imported by the active route until the RPC migration has
 * been deployed and the cutover receives a separate review.
 */
export async function readSourcePublicationBundle(
  supabase: SourcePublicationRpcClient,
  window: Period,
  options: ReadSourcePublicationBundleOptions = {},
  dependencies: ReadSourcePublicationBundleDependencies = {}
): Promise<ReadSourcePublicationBundleResult> {
  const perAliasLimit = requirePositiveSafeInteger(
    options.perAliasLimit ?? SOURCE_PUBLICATION_PER_ALIAS_LIMIT,
    'perAliasLimit'
  )
  const maxAgeHours = requirePositiveSafeInteger(
    options.maxAgeHours ?? DEFAULT_SOURCE_PUBLICATION_MAX_AGE_HOURS,
    'maxAgeHours'
  )
  const timeoutMs = requirePositiveSafeInteger(
    options.timeoutMs ?? SOURCE_PUBLICATION_RPC_TIMEOUT_MS,
    'timeoutMs'
  )

  // From before the call: an executor may send the query as soon as it is called.
  const queryStartedAt = Date.now()
  let query: AbortableRpcQuery
  try {
    query = callPublicationBundleRpc(supabase, window, perAliasLimit, maxAgeHours)
  } catch (error) {
    if (error instanceof SourcePublicationBundleReaderError) throw error
    fail(
      'rpc_error',
      `[${window}] ${SOURCE_PUBLICATION_BUNDLE_RPC} call failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    )
  }

  const response = await runRpcWithTimeout(query, timeoutMs, window)
  const parseStartedAt = Date.now()
  const data = requireRpcData(response, window, SOURCE_PUBLICATION_BUNDLE_RPC)
  return projectSourcePublicationBundle(
    decodeColumnarScoreBundle(data),
    window,
    { perAliasLimit, maxAgeHours, now: options.now },
    dependencies,
    { queryMs: parseStartedAt - queryStartedAt, parseStartedAt }
  )
}

/** The data of a successful RPC envelope; any other envelope is a read failure. */
export function requireRpcData(response: RpcEnvelope, window: Period, rpcName: string): unknown {
  if (!response || typeof response !== 'object') {
    fail('rpc_error', `[${window}] ${rpcName} returned no envelope`)
  }
  if (response.error !== null && response.error !== undefined) {
    fail('rpc_error', `[${window}] ${rpcName} failed: ${describeRpcError(response.error)}`)
  }
  if (response.data === null || response.data === undefined) {
    fail('rpc_null', `[${window}] ${rpcName} returned null data`)
  }
  return response.data
}

/**
 * Strictly parse one object-form bundle (scoreRows + physicalBoards, however
 * it was read) and project its fresh rows onto TraderRows.
 */
export function projectSourcePublicationBundle(
  bundle: unknown,
  window: Period,
  options: {
    perAliasLimit: number
    perAliasLimitBySource?: ReadonlyMap<string, number>
    maxAgeHours: number
    now?: Date
  },
  dependencies: ReadSourcePublicationBundleDependencies,
  timing: { queryMs: number; parseStartedAt: number }
): ReadSourcePublicationBundleResult {
  // Nothing below this line runs unless every score row and physical board has
  // passed the strict publication-evidence contract.
  const evidence = parseSourcePublicationEvidence(bundle, {
    window,
    rankLimit: options.perAliasLimit,
    rankLimitBySource: options.perAliasLimitBySource,
    now: options.now,
    maxAgeHours: options.maxAgeHours,
  })
  const mapScoreRow = dependencies.mapScoreRow ?? mapArenaScoreRowToTraderRow
  const freshRowCounts = new Map(evidence.freshAliases.map((alias) => [alias.source, 0]))
  const traderRows: TraderRow[] = []

  for (const row of evidence.freshScoreRows) {
    traderRows.push(mapScoreRow(row))
    freshRowCounts.set(row.platform, (freshRowCounts.get(row.platform) ?? 0) + 1)
  }

  return {
    evidence,
    traderRows,
    freshRowCounts,
    timings: { queryMs: timing.queryMs, parseMs: Date.now() - timing.parseStartedAt },
  }
}
