/**
 * JSON-endpoint replay — the single biggest optimization (spec §2.2).
 *
 * After one warm page load establishes a session, adapters replay the
 * captured XHR endpoints directly with native page/cursor params instead
 * of clicking through the UI. This module provides the paginated replay
 * loop with the spec's data-quality rules built in:
 *   - completeness assertion: pages_fetched × page_size ≥ actual_count and
 *     the last page is short or empty (spec §5.6)
 *   - degenerate-page stop rule: stop when a full page fails the
 *     "non-degenerate row" predicate (the XT-spot all-zero failure mode)
 *
 * The replay loop depends only on the JsonFetcher interface so it is
 * unit-testable without Playwright; apiFetcher() adapts a Playwright
 * APIRequestContext (browser-context bound → same egress IP as session).
 */

import type { APIRequestContext } from 'playwright'
import {
  LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT,
  LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT,
  projectPartitionedNumericParserPage,
  type BuildLeaderboardAcquisitionManifestV4Input,
  type BuildLeaderboardAcquisitionManifestInput,
  type LeaderboardAcquisitionPaginationPosition,
  type LeaderboardAcquisitionParserTransformation,
  type LeaderboardAcquisitionReportEvidence,
  type LeaderboardIdentityEvidence,
  type LeaderboardPartitionedNumericPaginationPosition,
  type LeaderboardPartitionedNumericParserPageBinding,
  type LeaderboardPartitionedNumericParserTransformation,
} from '../acquisition-manifest'
import {
  LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
  SIGNED_BOUNDARY_TERMINATION_REASON,
  leaderboardExhaustionCompletenessSchema,
  leaderboardExhaustionDeclarationSchema,
  signedBoundaryInScope,
  signedBoundaryPageFacts,
  type LeaderboardExhaustionCompleteness,
  type LeaderboardExhaustionDeclaration,
  type SignedBoundarySegment,
} from '../acquisition-exhaustion'
import type { FetchSession, ReplayRequestTemplate } from './types'
import type { RawPage } from '../core/types'
import { strictCanonicalJson, strictCanonicalSha256 } from '../strict-canonical-json'
import { BlockedUpstreamError, isBlockedStatus } from './rate-limiter'
import { CircuitOpenError } from './circuit'

export interface JsonResponse {
  status: number
  json: unknown
  /** `cf-mitigated` response header, when the fetcher can read headers. */
  challenge?: string | null
}

/** Read the Cloudflare mitigation header (e.g. "challenge"), if present. */
export function cloudflareMitigation(headers: Record<string, string>): string | null {
  const value = headers['cf-mitigated']
  return typeof value === 'string' && /^[a-z_-]{1,32}$/i.test(value) ? value : null
}

export type JsonFetcher = (template: ReplayRequestTemplate) => Promise<JsonResponse>

/** Adapt a Playwright APIRequestContext into a JsonFetcher. */
export function apiFetcher(api: APIRequestContext): JsonFetcher {
  return async (template) => {
    const response =
      template.method === 'POST'
        ? await api.post(template.url, {
            headers: template.headers,
            data: template.body as Record<string, unknown> | string | undefined,
          })
        : await api.get(template.url, { headers: template.headers })
    const status = response.status()
    let json: unknown = null
    try {
      json = await response.json()
    } catch {
      // leave null — caller decides whether a non-JSON body is fatal
    }
    // Header evidence is diagnostic only: a response without readable headers
    // (or a test double) must never turn a capture into a failure.
    const headers = typeof response.headers === 'function' ? response.headers() : {}
    return { status, json, challenge: cloudflareMitigation(headers) }
  }
}

/**
 * JsonFetcher that executes requests INSIDE the page context (same-origin
 * fetch). Use when the external APIRequestContext is fingerprint-blocked
 * but the site accepts its own page's requests (e.g. Bitget UTA API).
 */
export function pageFetcher(session: FetchSession): JsonFetcher {
  return (template) => session.pageFetch(template)
}

/**
 * 404/410 from a replay: the upstream resource (typically a trader profile)
 * does not exist / is gone. Distinct from transient failures so per-trader
 * crawlers can back off instead of retrying it every continuation hop.
 */
export class UpstreamGoneError extends Error {
  constructor(
    public readonly status: 404 | 410,
    url: string
  ) {
    super(`[ingest] replay ${status} for ${url}`)
    this.name = 'UpstreamGoneError'
  }
}

/** One paced replay request; throws BlockedUpstreamError on 401/403/429. */
export async function replayJson(
  session: FetchSession,
  fetcher: JsonFetcher,
  template: ReplayRequestTemplate
): Promise<unknown> {
  return session.paced(async () => {
    const { status, json, challenge } = await fetcher(template)
    if (isBlockedStatus(status)) {
      throw new BlockedUpstreamError(status, template.url, challenge ?? null)
    }
    if (status === 404 || status === 410) throw new UpstreamGoneError(status, template.url)
    if (status < 200 || status >= 300) {
      throw new Error(`[ingest] replay ${status} for ${template.url}`)
    }
    return json
  })
}

/**
 * Read one identity-evidence response (a GET with no request parameters) and
 * keep it exactly as answered. Throws when the answer is not a 2xx success
 * that `assertSuccess` accepts: an error page is never identity evidence.
 */
export async function captureLeaderboardIdentityEvidence(opts: {
  session: FetchSession
  fetcher: JsonFetcher
  kind: CapturedLeaderboardIdentityEvidence['kind']
  url: string
  headers?: Record<string, string>
  /** Throws when the payload is not a success answer of the expected shape. */
  assertSuccess: (payload: unknown) => void
  now?: () => string
}): Promise<CapturedLeaderboardIdentityEvidence> {
  const requestUrl = new URL(opts.url)
  if (requestUrl.search !== '' || requestUrl.hash !== '') {
    throw new TypeError('[ingest] identity evidence request must not carry a query or fragment')
  }
  const publicUrl = `${requestUrl.origin}${requestUrl.pathname}`
  // The checks run inside the paced callback (as in replayJson) so the
  // source's circuit and backoff count a blocked or failed answer as one.
  const { status, json } = await opts.session.paced(async () => {
    const answered = await opts.fetcher({
      url: publicUrl,
      method: 'GET',
      headers: opts.headers ?? {},
    })
    if (isBlockedStatus(answered.status)) {
      throw new BlockedUpstreamError(answered.status, publicUrl, answered.challenge ?? null)
    }
    if (answered.status < 200 || answered.status >= 300) {
      throw new Error(`[ingest] identity evidence ${answered.status} for ${publicUrl}`)
    }
    opts.assertSuccess(answered.json)
    return answered
  })
  // Fails here, not at manifest time, when the answer is not canonical JSON.
  strictCanonicalSha256(json)
  return deepFreezeJson({
    kind: opts.kind,
    rawPage: {
      pageIndex: 1,
      payload: json,
      url: publicUrl,
      fetchedAt: (opts.now ?? (() => new Date().toISOString()))(),
    },
    requestSha256: strictCanonicalSha256({ method: 'GET', url: publicUrl }),
    httpStatus: status,
  }) as CapturedLeaderboardIdentityEvidence
}

export class IncompleteCrawlError extends Error {
  constructor(
    public readonly details: {
      pagesFetched: number
      pageSize: number | null
      reportedTotal: number | null
      rowsSeen: number
    }
  ) {
    super(
      `[ingest] incomplete crawl: ${details.rowsSeen} rows over ` +
        `${details.pagesFetched} pages vs reported total ${details.reportedTotal}`
    )
    this.name = 'IncompleteCrawlError'
  }
}

export const LEADERBOARD_PUBLIC_REQUEST_PROJECTION_CONTRACT =
  'arena.ingest.leaderboard-public-request-projection@1' as const

export interface LeaderboardPublicRequestProjection {
  data_contract: typeof LEADERBOARD_PUBLIC_REQUEST_PROJECTION_CONTRACT
  method: ReplayRequestTemplate['method']
  url: string
  body: unknown
  pagination_binding: LeaderboardNumericPageBinding
  request_page_index: number
}

export interface LeaderboardPublicRequestProjectionInput {
  method: ReplayRequestTemplate['method']
  url: string
  body?: unknown
}

export type LeaderboardNumericPageBinding =
  | { location: 'query'; key: string }
  /** A query page number that starts at 0: evidence page N is requested as N - 1. */
  | { location: 'query_zero_based'; key: string }
  | { location: 'query_offset'; key: string; page_size: number }
  | { location: 'body'; path: string[] }

const SENSITIVE_EVIDENCE_KEY_PARTS = [
  'authorization',
  'bearer',
  'cookie',
  'credential',
  'csrf',
  'jwt',
  'passphrase',
  'password',
  'privatekey',
  'secret',
  'session',
  'signature',
  'token',
  'xsrf',
] as const

function isSensitiveEvidenceKey(key: string): boolean {
  const normalized = key
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  if (normalized === 'auth' || normalized === 'key') return true
  if (normalized === 'apikey' || normalized === 'accesskey') return true
  return SENSITIVE_EVIDENCE_KEY_PARTS.some(
    (part) => normalized === part || normalized.startsWith(part) || normalized.endsWith(part)
  )
}

function assertPublicEvidenceValue(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertPublicEvidenceValue(item, `${path}[${index}]`))
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveEvidenceKey(key)) {
      throw new TypeError(`[ingest] public request evidence rejects sensitive field ${path}.${key}`)
    }
    assertPublicEvidenceValue(child, `${path}.${key}`)
  }
}

/**
 * Stable caller-declared public projection of one leaderboard request. It is
 * not the wire-request identity: actual URLs, headers, and unselected request
 * fields stay outside this contract. Adapters must construct this value from
 * an explicit allowlist of public endpoint and pagination fields.
 */
export function leaderboardPublicRequestProjection(
  input: LeaderboardPublicRequestProjectionInput,
  pageBinding: LeaderboardNumericPageBinding
): LeaderboardPublicRequestProjection {
  if (input.method !== 'GET' && input.method !== 'POST') {
    throw new TypeError('[ingest] leaderboard request method must be GET or POST')
  }
  if (input.method === 'GET' && input.body !== undefined && input.body !== null) {
    throw new TypeError('[ingest] GET leaderboard requests must not declare an ignored body')
  }
  if (typeof input.url !== 'string' || input.url.trim() !== input.url) {
    throw new TypeError('[ingest] leaderboard request URL must be canonical and public')
  }
  let url: URL
  try {
    url = new URL(input.url)
  } catch {
    throw new TypeError('[ingest] leaderboard request URL must be canonical and public')
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError('[ingest] leaderboard request URL must be canonical and public')
  }
  for (const key of url.searchParams.keys()) {
    if (isSensitiveEvidenceKey(key)) {
      throw new TypeError(`[ingest] public request evidence rejects sensitive query field ${key}`)
    }
  }

  if (
    input.method === 'POST' &&
    input.body !== undefined &&
    input.body !== null &&
    (typeof input.body !== 'object' || Array.isArray(input.body))
  ) {
    throw new TypeError('[ingest] public POST request evidence body must be a JSON object or null')
  }

  const canonicalBody: unknown = JSON.parse(
    strictCanonicalJson(input.method === 'GET' ? null : (input.body ?? null))
  )
  assertPublicEvidenceValue(canonicalBody, 'body')
  const canonicalBinding = JSON.parse(
    strictCanonicalJson(pageBinding)
  ) as LeaderboardNumericPageBinding
  const requestPageIndex = pageIndexFromPublicProjection(url, canonicalBody, canonicalBinding)

  const projection: LeaderboardPublicRequestProjection = {
    data_contract: LEADERBOARD_PUBLIC_REQUEST_PROJECTION_CONTRACT,
    method: input.method,
    url: url.href,
    body: canonicalBody,
    pagination_binding: canonicalBinding,
    request_page_index: requestPageIndex,
  }
  return deepFreezeJson(
    JSON.parse(strictCanonicalJson(projection)) as LeaderboardPublicRequestProjection
  ) as LeaderboardPublicRequestProjection
}

export function leaderboardPublicRequestSha256(
  input: LeaderboardPublicRequestProjectionInput,
  pageBinding: LeaderboardNumericPageBinding
): string {
  return strictCanonicalSha256(leaderboardPublicRequestProjection(input, pageBinding))
}

type ManifestTerminationReason = BuildLeaderboardAcquisitionManifestInput['termination_reason']

export type NumericLeaderboardTerminationReason = Extract<
  ManifestTerminationReason,
  | 'reported_population_reached'
  | 'reported_page_count_reached'
  | 'short_page'
  | 'empty_page'
  | 'cursor_exhausted'
  | 'degenerate_page'
  | 'caller_limit'
  | 'safety_limit'
  | 'upstream_error'
>

type NumericPaginationPosition = Extract<
  LeaderboardAcquisitionPaginationPosition,
  { kind: 'page_index' }
>
type PartitionedNumericPaginationPosition = LeaderboardPartitionedNumericPaginationPosition

interface CapturedLeaderboardSourcePageBase {
  rawPage: RawPage
  /** Rows in the upstream collection before parser validation or dedupe. */
  sourceRowCount: number
  requestSha256: string
  httpStatus: number
  sourceReports: {
    population: LeaderboardAcquisitionReportEvidence
    page_count: LeaderboardAcquisitionReportEvidence
    current_page: LeaderboardAcquisitionReportEvidence
    page_size: LeaderboardAcquisitionReportEvidence
  }
}

export interface CapturedLeaderboardSourcePage extends CapturedLeaderboardSourcePageBase {
  paginationPosition: NumericPaginationPosition
}

export interface CapturedPartitionedNumericLeaderboardSourcePage extends CapturedLeaderboardSourcePageBase {
  paginationPosition: PartitionedNumericPaginationPosition
}

/**
 * One exact upstream response that identifies traders of the board without
 * being a board page (#772: MEXC's AI-agent roster). It is captured in the
 * same attempt as the board and bound to the manifest by its payload hash.
 */
export interface CapturedLeaderboardIdentityEvidence {
  kind: 'uid_roster'
  rawPage: RawPage
  /** sha256 of the canonical public request ({ method, url }, no query). */
  requestSha256: string
  httpStatus: number
}

export interface LeaderboardCapture {
  /** Exact parsed JSON response values, including terminal/error responses. */
  sourcePages: CapturedLeaderboardSourcePage[]
  /** Successful non-empty, non-degenerate pages safe to hand to the parser. */
  parsePages: RawPage[]
  terminationReason: NumericLeaderboardTerminationReason
  captureConfig: BuildLeaderboardAcquisitionManifestInput['capture_config']
  /** Every parser page is the exact RawPage at the listed 1-based source ordinal. */
  parserTransformation: Extract<
    LeaderboardAcquisitionParserTransformation,
    { kind: 'identity_projection' }
  >
  /**
   * Exhausted-mode completeness evidence; present only when the capture
   * declared `exhaustion` and every source page was a success answer.
   */
  completeness?: LeaderboardExhaustionCompleteness
  /**
   * One segment of a signed_boundary board (#715): the facts of each page it
   * read. Present only when the capture read a `segment` and every source
   * page was a success answer. The board's completeness block is assembled
   * over both segments by capturePartitionedNumericLeaderboard.
   */
  signedBoundarySegment?: SignedBoundarySegmentCapture
  /**
   * Present only when the adapter read identity evidence in this attempt. A
   * replay of a stored attempt carries the block its manifest recorded.
   */
  identityEvidence?: CapturedLeaderboardIdentityEvidence | { recorded: LeaderboardIdentityEvidence }
}

/** The facts of one page of a signed_boundary segment (see signedBoundaryPageFacts). */
export interface SignedBoundarySegmentPage {
  request_sha256: string
  response_sha256: string
  row_count: number
  /** sha256 of every row key of the page, in order (excluded rows included). */
  row_keys_sha256: string
  in_scope_rows: number
  leading_in_scope_rows: number
  order_breaks: number
  in_scope_keys_sha256: string
  in_scope_keys: string[]
  /** identity_merge only: the identity of each in-scope row, in order. */
  in_scope_identities: string[] | null
}

export interface SignedBoundarySegmentCapture {
  segment: SignedBoundarySegment
  pages: SignedBoundarySegmentPage[]
}

export type NumericLeaderboardCapture = LeaderboardCapture

export type LeaderboardPartitionedNumericCaptureTopology =
  BuildLeaderboardAcquisitionManifestV4Input['pagination_topology'] & {
    expected_partition_ids: string[]
  }

export interface PartitionedNumericLeaderboardCapture {
  sourcePages: CapturedPartitionedNumericLeaderboardSourcePage[]
  parsePages: RawPage[]
  terminationReason: NumericLeaderboardTerminationReason | 'unknown'
  captureConfig: BuildLeaderboardAcquisitionManifestInput['capture_config']
  parserTransformation: LeaderboardPartitionedNumericParserTransformation
  paginationTopology: LeaderboardPartitionedNumericCaptureTopology
  /**
   * signed_boundary only (#715): the completeness block over both segments,
   * with global page ordinals. Present only when every page of both segments
   * was a success answer and at least two re-reads were answered.
   */
  completeness?: LeaderboardExhaustionCompleteness
}

export type AnyLeaderboardCapture = LeaderboardCapture | PartitionedNumericLeaderboardCapture

export type LeaderboardCaptureMode = 'identity' | 'partitioned_numeric'

/**
 * Route a runtime capture only when its parser projection and pagination
 * topology form one reviewed pair. This is deliberately stricter than a
 * property-existence check: malformed partition evidence must never fall back
 * to the legacy identity/V3 path.
 */
export function leaderboardCaptureMode(capture: AnyLeaderboardCapture): LeaderboardCaptureMode {
  const transformation = capture.parserTransformation
  const hasPaginationTopology = Object.prototype.hasOwnProperty.call(capture, 'paginationTopology')

  if (transformation.kind === 'identity_projection') {
    if (hasPaginationTopology) {
      throw new TypeError('[ingest] identity leaderboard capture cannot declare partition topology')
    }
    return 'identity'
  }

  if (transformation.kind !== 'partitioned_numeric_projection' || !hasPaginationTopology) {
    throw new TypeError(
      '[ingest] partitioned leaderboard capture requires its exact pagination topology'
    )
  }

  if (transformation.algorithm_contract !== LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT) {
    throw new TypeError('[ingest] partitioned leaderboard parser contract is unsupported')
  }
  const topologyValue = (capture as { paginationTopology?: unknown }).paginationTopology
  if (
    topologyValue === null ||
    typeof topologyValue !== 'object' ||
    Array.isArray(topologyValue) ||
    Object.keys(topologyValue).length !== 5 ||
    !['kind', 'aggregation_contract', 'rank_scope', 'expected_partition_ids', 'partitions'].every(
      (field) => Object.prototype.hasOwnProperty.call(topologyValue, field)
    )
  ) {
    throw new TypeError('[ingest] partitioned leaderboard capture topology shape is unsupported')
  }
  const topology = topologyValue as PartitionedNumericLeaderboardCapture['paginationTopology']
  if (
    topology.kind !== 'partitioned_numeric' ||
    topology.aggregation_contract !== LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT ||
    topology.rank_scope !== 'partition_local_concatenated_for_storage'
  ) {
    throw new TypeError('[ingest] partitioned leaderboard capture topology contract is unsupported')
  }
  return 'partitioned_numeric'
}

export function isPartitionedNumericLeaderboardCapture(
  capture: AnyLeaderboardCapture
): capture is PartitionedNumericLeaderboardCapture {
  return leaderboardCaptureMode(capture) === 'partitioned_numeric'
}

/**
 * An upstream transport, HTTP, or response-validation failure is both durable
 * evidence and a failed job attempt. A null status means no canonical HTTP
 * response was available. The caller persists `capture` in its failed-run
 * transaction, then rethrows so the queue retry policy remains active.
 */
export class LeaderboardCaptureUpstreamError<
  TCapture extends AnyLeaderboardCapture = AnyLeaderboardCapture,
> extends Error {
  constructor(
    public readonly status: number | null,
    public readonly publicUrl: string,
    public readonly capture: TCapture,
    public readonly cause: Error
  ) {
    super(
      status === null
        ? `[ingest] leaderboard capture failed before a canonical response for ${publicUrl}: ${cause.message}`
        : `[ingest] leaderboard capture upstream ${status} for ${publicUrl}: ${cause.message}`
    )
    this.name = 'LeaderboardCaptureUpstreamError'
  }
}

export interface NumericLeaderboardPageMeta {
  /** Upstream collection length before parser validation or dedupe. */
  rowCount: number
  reportedPopulation: number | null
  reportedPageCount: number | null
  reportedCurrentPage: number | null
  reportedPageSize: number | null
}

export interface CaptureNumericLeaderboardOptions {
  session: FetchSession
  fetcher: JsonFetcher
  signal?: AbortSignal
  /**
   * Actual request, which may contain credentials and is never persisted.
   * `firstPagePayload` is page one's response (null while building page one),
   * for boards whose later requests carry a token from page one (okx dataVer);
   * any such field must be allowlisted in the public projection.
   */
  buildRequest: (pageIndex: number, context: { firstPagePayload: unknown }) => ReplayRequestTemplate
  /**
   * Required allowlisted public projection. Build this separately; never copy
   * an authenticated actual URL/body wholesale. This URL is persisted in RAW.
   */
  projectPublicRequest: (
    actualRequest: ReplayRequestTemplate,
    pageIndex: number
  ) => LeaderboardPublicRequestProjectionInput
  /** Public query/body path whose exact value binds the canonical 1-based page. */
  pageBinding: LeaderboardNumericPageBinding
  /** Validate one response against its exact 1-based request page. */
  extractMeta: (payload: unknown, requestPageIndex: number) => NumericLeaderboardPageMeta
  pageSize: number | null
  isDegenerate?: (payload: unknown) => boolean
  /** Optional validation/smoke cap. It only counts as limiting if reached. */
  callerPageCap?: number | null
  /** Absolute loop guard, independent of source configuration. */
  safetyPageCap?: number
  /** Test hook; production uses canonical UTC timestamps from Date. */
  now?: () => string
  /**
   * Waits before re-issuing a page request whose transport failed before any
   * HTTP response (see TRANSPORT_RETRY_DELAYS_MS). Pass [] to disable.
   */
  transportRetryDelaysMs?: readonly number[]
  /** Test hook for the wait between transport retries. */
  sleep?: (ms: number) => Promise<void>
  /**
   * Exhausted completeness: the source reports no population, so the board is
   * proven complete by its declared end signal, row identity, and stability.
   * Must equal the source's registered arena.leaderboard_exhaustion_contracts row.
   */
  exhaustion?: LeaderboardExhaustionDeclaration | null
  /**
   * signed_boundary only: the segment this capture reads (1 = the value
   * descending, 2 = ascending). It ends on the first page holding a row out of
   * the segment's scope (cursor_exhausted). Required exactly when `exhaustion`
   * is a signed_boundary declaration; the board is captured by
   * capturePartitionedNumericLeaderboard, one partition per segment.
   */
  segment?: SignedBoundarySegment
}

export type CapturePartitionedNumericLeaderboardPartition = Omit<
  CaptureNumericLeaderboardOptions,
  | 'session'
  | 'fetcher'
  | 'now'
  | 'pageSize'
  | 'signal'
  | 'exhaustion'
  | 'transportRetryDelaysMs'
  | 'sleep'
  | 'segment'
> & {
  partitionId: string
  /** V4 parser bindings require one positive page size shared by every partition. */
  pageSize: number
  /** signed_boundary only: the segment this partition reads (see `exhaustion`). */
  segment?: SignedBoundarySegment
}

export interface CapturePartitionedNumericLeaderboardOptions {
  session: FetchSession
  fetcher: JsonFetcher
  signal?: AbortSignal
  /** Declaration order is canonical storage and partition-local rank order. */
  partitions: readonly CapturePartitionedNumericLeaderboardPartition[]
  /** Test hook; shared so timestamps remain one monotonic capture sequence. */
  now?: () => string
  /** Forwarded to every partition (see CaptureNumericLeaderboardOptions). */
  transportRetryDelaysMs?: readonly number[]
  /** Test hook for the wait between transport retries. */
  sleep?: (ms: number) => Promise<void>
  /**
   * signed_boundary only (#715): the board's declaration. The partitions are
   * then exactly its two segments, segment 1 then segment 2; after both are
   * read, each segment's first page and boundary page are read again, and the
   * completeness block is assembled over both with global page ordinals.
   */
  exhaustion?: LeaderboardExhaustionDeclaration | null
}

/**
 * A page request that fails before any HTTP response (socket reset, DNS, TLS,
 * fetch timeout) is re-issued after these waits. Such a failure leaves nothing
 * to record, and without a retry one of them voids the whole capture: on
 * 2026-11-22 a 2,039-page bybit_mt5 scan was lost at page 1,221 after 107
 * minutes. HTTP responses (blocked, 4xx, 5xx) are evidence and are never
 * retried here; an open circuit is not retried either.
 */
export const TRANSPORT_RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000]

function assertSafeInteger(value: number, label: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || Object.is(value, -0) || value < minimum) {
    const qualifier = minimum === 0 ? 'non-negative' : 'positive'
    throw new TypeError(
      `[ingest] ${label} must be a ${qualifier} safe integer and not negative zero`
    )
  }
}

function throwIfCaptureCancelled(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const reason = signal.reason
  throw reason instanceof Error ? reason : new Error('[ingest] leaderboard capture cancelled')
}

function assertOptionalReport(value: number | null, label: string): void {
  if (value !== null) assertSafeInteger(value, label, 0)
}

function reportEvidence(value: number | null): LeaderboardAcquisitionReportEvidence {
  return value === null ? { state: 'not_reported' } : { state: 'reported', value }
}

function canonicalTimestamp(now: () => string): string {
  const value = now()
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new TypeError('[ingest] capture clock must return a canonical ISO timestamp')
  }
  return value
}

function deepFreezeJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value as Record<string, unknown>)) deepFreezeJson(child)
  return Object.freeze(value)
}

function canonicalFrozenSnapshot(value: unknown): unknown {
  return deepFreezeJson(JSON.parse(strictCanonicalJson(value)))
}

function canonicalPositivePageIndex(value: unknown): number {
  const numeric = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value
  if (typeof numeric !== 'number') {
    throw new TypeError('[ingest] public request page binding must resolve to a positive integer')
  }
  assertSafeInteger(numeric, 'public request page binding', 1)
  return numeric
}

function canonicalNonNegativePageOffset(value: unknown): number {
  const numeric =
    typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) ? Number(value) : value
  if (typeof numeric !== 'number') {
    throw new TypeError(
      '[ingest] public request page offset binding must resolve to a non-negative integer'
    )
  }
  assertSafeInteger(numeric, 'public request page offset binding', 0)
  return numeric
}

function queryBindingValue(url: URL, key: string): string {
  if (key.length === 0 || key.trim() !== key) {
    throw new TypeError('[ingest] public query page binding key must be canonical')
  }
  const values = url.searchParams.getAll(key)
  if (values.length !== 1) {
    throw new TypeError('[ingest] public query page binding must resolve exactly once')
  }
  return values[0]
}

function pageIndexFromPublicProjection(
  url: URL,
  body: unknown,
  binding: LeaderboardNumericPageBinding
): number {
  if (binding.location === 'query') {
    return canonicalPositivePageIndex(queryBindingValue(url, binding.key))
  }

  if (binding.location === 'query_zero_based') {
    const zeroBased = canonicalNonNegativePageOffset(queryBindingValue(url, binding.key))
    const pageIndex = zeroBased + 1
    assertSafeInteger(pageIndex, 'public request zero-based page binding resolved page index', 1)
    return pageIndex
  }

  if (binding.location === 'query_offset') {
    assertSafeInteger(binding.page_size, 'public request page offset binding page size', 1)
    const offset = canonicalNonNegativePageOffset(queryBindingValue(url, binding.key))
    if (offset % binding.page_size !== 0) {
      throw new TypeError(
        '[ingest] public request page offset binding must align to the declared page size'
      )
    }
    const pageIndex = offset / binding.page_size + 1
    assertSafeInteger(pageIndex, 'public request page offset binding resolved page index', 1)
    return pageIndex
  }

  if (
    binding.path.length === 0 ||
    binding.path.some((segment) => segment.length === 0 || segment.trim() !== segment)
  ) {
    throw new TypeError('[ingest] public body page binding path must be non-empty and canonical')
  }
  let value = body
  for (const segment of binding.path) {
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !Object.prototype.hasOwnProperty.call(value, segment)
    ) {
      throw new TypeError('[ingest] public body page binding path must exist')
    }
    value = (value as Record<string, unknown>)[segment]
  }
  return canonicalPositivePageIndex(value)
}

function canonicalRequestTemplate(input: ReplayRequestTemplate): ReplayRequestTemplate {
  const url = absoluteHttpUrl(input.url, 'actual leaderboard request URL')
  const body = input.body === undefined ? undefined : canonicalFrozenSnapshot(input.body)
  return Object.freeze({
    url: url.href,
    method: input.method,
    headers: canonicalFrozenSnapshot(input.headers) as Record<string, string>,
    ...(body === undefined ? {} : { body }),
  })
}

function absoluteHttpUrl(value: string, label: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError(`[ingest] ${label} must be an absolute HTTP(S) URL`)
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError(`[ingest] ${label} must be an absolute HTTP(S) URL without credentials`)
  }
  return url
}

function assertPublicProjectionOfActualRequest(
  actual: ReplayRequestTemplate,
  projection: LeaderboardPublicRequestProjection
): void {
  if (projection.method !== actual.method) {
    throw new TypeError('[ingest] public request method must match the actual request method')
  }
  const actualUrl = absoluteHttpUrl(actual.url, 'actual leaderboard request URL')
  const publicUrl = new URL(projection.url)
  if (publicUrl.origin !== actualUrl.origin || publicUrl.pathname !== actualUrl.pathname) {
    throw new TypeError(
      '[ingest] public request URL must retain the actual request origin and path'
    )
  }

  const remainingActualQuery = [...actualUrl.searchParams.entries()]
  for (const publicEntry of publicUrl.searchParams.entries()) {
    const index = remainingActualQuery.findIndex(
      ([key, value]) => key === publicEntry[0] && value === publicEntry[1]
    )
    if (index < 0) {
      throw new TypeError(
        '[ingest] public request query must be an exact subset of the actual query'
      )
    }
    remainingActualQuery.splice(index, 1)
  }

  if (actual.method === 'GET') {
    if (actual.body !== undefined && actual.body !== null) {
      throw new TypeError('[ingest] actual GET leaderboard requests must not declare a body')
    }
    return
  }
  const actualBody = actual.body ?? null
  if (actualBody !== null && (typeof actualBody !== 'object' || Array.isArray(actualBody))) {
    throw new TypeError(
      '[ingest] actual POST leaderboard request body must be a JSON object or null'
    )
  }
  if (projection.body === null) return
  if (actualBody === null) {
    throw new TypeError(
      '[ingest] public request body cannot add fields absent from the actual body'
    )
  }

  const actualRecord = actualBody as Record<string, unknown>
  const publicRecord = projection.body as Record<string, unknown>
  for (const [key, value] of Object.entries(publicRecord)) {
    if (
      !Object.prototype.hasOwnProperty.call(actualRecord, key) ||
      strictCanonicalJson(actualRecord[key]) !== strictCanonicalJson(value)
    ) {
      throw new TypeError(
        '[ingest] public request body must be an exact field subset of actual body'
      )
    }
  }
}

class CapturedHttpResponseError extends Error {
  constructor(
    public readonly status: number,
    public readonly responseJson: unknown,
    url: string
  ) {
    super(`[ingest] leaderboard replay ${status} for ${url}`)
    this.name = 'CapturedHttpResponseError'
  }
}

class CapturedBlockedHttpResponseError extends BlockedUpstreamError {
  constructor(
    status: number,
    public readonly responseJson: unknown,
    url: string,
    challenge: string | null = null
  ) {
    super(status, url, challenge)
    this.name = 'CapturedBlockedHttpResponseError'
  }
}

function capturedHttpFailure(
  error: unknown
): CapturedHttpResponseError | CapturedBlockedHttpResponseError | null {
  return error instanceof CapturedHttpResponseError ||
    error instanceof CapturedBlockedHttpResponseError
    ? error
    : null
}

interface ConsistentReport {
  value: number | null
  conflicting: boolean
}

function addReport(report: ConsistentReport, value: number | null): void {
  if (value === null || report.conflicting) return
  if (report.value === null) report.value = value
  else if (report.value !== value) report.conflicting = true
}

/**
 * Resolve a declared payload path. A canonical decimal segment indexes into an
 * array (e.g. okx `data.0.ranks`, whose envelope wraps the board in a one-item
 * array); every other segment must name an own key of an object.
 */
function exhaustionPayloadPath(payload: unknown, path: readonly string[]): unknown {
  let value = payload
  for (const segment of path) {
    if (Array.isArray(value)) {
      if (!/^(0|[1-9][0-9]{0,8})$/.test(segment)) return undefined
      const index = Number(segment)
      if (index >= value.length) return undefined
      value = value[index]
      continue
    }
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !Object.prototype.hasOwnProperty.call(value, segment)
    ) {
      return undefined
    }
    value = (value as Record<string, unknown>)[segment]
  }
  return value
}

function exhaustionRowKey(row: unknown, path: readonly string[], index: number): string {
  const value = exhaustionPayloadPath(row, path)
  if (typeof value === 'string' && value.length > 0 && value.trim() === value) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)) {
    return String(value)
  }
  throw new TypeError(
    `[ingest] exhausted capture row ${index + 1} has no stable key at ${path.join('.')}`
  )
}

function exhaustionSignalScalar(value: unknown, label: string): string | number | boolean | null {
  if (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && value.length <= 256) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0))
  ) {
    return value
  }
  throw new TypeError(`[ingest] exhausted capture ${label} must be a JSON scalar`)
}

interface ExhaustionPageFacts {
  rowKeys: string[]
  rowKeysSha256: string
  /** Each row's identity (identity_merge.identity_path); null without identity_merge. */
  identityKeys: string[] | null
  endSignalValue: string | number | boolean | null
  versionTokenSha256: string | null
  /** The board total a page with rows reports; null unless board_version is reported_total_drift. */
  reportedTotal: number | null
  /** ranked_snapshot only: placeholder rows, and every row's timestamp and rank. */
  rankedSnapshot: { placeholderRows: number; timestamps: number[]; ranks: number[] } | null
}

/** Read the declared exhaustion facts of one success page; any absence fails the page. */
function exhaustionPageFacts(
  declaration: LeaderboardExhaustionDeclaration,
  payload: unknown,
  rowCount: number
): ExhaustionPageFacts {
  const declared = exhaustionPayloadPath(payload, declaration.list_path)
  // A page the adapter's page meta judged empty may carry no row array at all
  // (gate past its reported total, #1085): it holds no rows and no keys.
  const list = rowCount === 0 && (declared === null || declared === undefined) ? [] : declared
  if (!Array.isArray(list) || list.length !== rowCount) {
    throw new TypeError(
      `[ingest] exhausted capture row array ${declaration.list_path.join('.') || '(payload root)'} must hold the page rows`
    )
  }
  const rowKeys = list.map((row, index) => exhaustionRowKey(row, declaration.row_key_path, index))
  const identityPath = declaration.identity_merge?.identity_path ?? null
  const identityKeys =
    identityPath === null
      ? null
      : list.map((row, index) => exhaustionRowKey(row, identityPath, index))
  let endSignalValue: string | number | boolean | null = null
  const signal = declaration.end_signal
  if (signal.kind === 'signed_boundary') {
    // A two-segment board is not one numeric page sequence (#715).
    throw new TypeError('[ingest] signed_boundary is not captured as one page sequence')
  }
  if (
    signal.kind === 'reported_total_pages' &&
    rowCount === 0 &&
    (exhaustionPayloadPath(payload, signal.path) ?? null) === null
  ) {
    // The empty page past the end may report no total; the proof accepts a
    // null there only on the last page (every other page must report it).
    endSignalValue = null
  } else if (signal.kind !== 'short_page') {
    const raw = exhaustionPayloadPath(payload, signal.path)
    if (raw === undefined) {
      throw new TypeError(
        `[ingest] exhausted capture end signal ${signal.path.join('.')} is missing`
      )
    }
    endSignalValue = exhaustionSignalScalar(raw, `end signal ${signal.path.join('.')}`)
    // A page count reported as a canonical decimal string (okx totalPage "10")
    // is that integer; anything else is not a page count.
    // A page count or row total reported as a canonical decimal string (okx
    // totalPage "10") is that integer; anything else is not a count.
    const counted = signal.kind === 'page_count' || signal.kind === 'reported_total_pages'
    if (
      counted &&
      typeof endSignalValue === 'string' &&
      /^(0|[1-9][0-9]{0,8})$/.test(endSignalValue)
    ) {
      endSignalValue = Number(endSignalValue)
    }
    if (counted && (typeof endSignalValue !== 'number' || endSignalValue < 0)) {
      throw new TypeError(
        signal.kind === 'page_count'
          ? '[ingest] exhausted capture page count must be a non-negative integer'
          : '[ingest] exhausted capture reported total must be a non-negative integer'
      )
    }
  }
  let versionTokenSha256: string | null = null
  if (declaration.board_version.kind === 'token') {
    const token = exhaustionPayloadPath(payload, declaration.board_version.path)
    if (!((typeof token === 'string' && token.length > 0) || typeof token === 'number')) {
      throw new TypeError(
        `[ingest] exhausted capture board version ${declaration.board_version.path.join('.')} is missing`
      )
    }
    versionTokenSha256 = strictCanonicalSha256(token)
  }
  let reportedTotal: number | null = null
  // The empty page past the end of a board carries no rows and no usable total.
  if (declaration.board_version.kind === 'reported_total_drift' && rowCount > 0) {
    let total = exhaustionPayloadPath(payload, declaration.board_version.path)
    // A total reported as a canonical decimal string (bybit totalCount "32614")
    // is that integer; anything else is not a total.
    if (typeof total === 'string' && /^(0|[1-9][0-9]{0,8})$/.test(total)) total = Number(total)
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
      throw new TypeError(
        `[ingest] exhausted capture board total ${declaration.board_version.path.join('.')} must be a non-negative integer`
      )
    }
    reportedTotal = total
  }
  let rankedSnapshot: ExhaustionPageFacts['rankedSnapshot'] = null
  const ranked = declaration.ranked_snapshot
  if (ranked !== undefined) {
    const integerAt = (row: unknown, path: readonly string[], label: string, min: number) => {
      const value = exhaustionPayloadPath(row, path)
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
        throw new TypeError(
          `[ingest] exhausted capture row ${label} ${path.join('.')} must be an integer >= ${min}`
        )
      }
      return value
    }
    const placeholders = new Set(ranked.placeholder_keys)
    rankedSnapshot = {
      placeholderRows: rowKeys.filter((key) => placeholders.has(key)).length,
      timestamps: list.map((row) => integerAt(row, ranked.timestamp_path, 'timestamp', 1)),
      ranks: list.map((row) => integerAt(row, ranked.rank_path, 'rank', 1)),
    }
  }
  return {
    // ranked_snapshot: the counted keys are the identity rows; the page hash
    // (compared by the re-read) still covers every row, placeholders included.
    rowKeys:
      ranked === undefined
        ? rowKeys
        : rowKeys.filter((key) => !ranked.placeholder_keys.includes(key)),
    rowKeysSha256: strictCanonicalSha256(rowKeys),
    identityKeys,
    endSignalValue,
    versionTokenSha256,
    reportedTotal,
    rankedSnapshot,
  }
}

/**
 * signed_boundary row key: the value at row_key_path, or, for a row with
 * nothing there, at row_key_fallback_path (bitget_futures: a type 1 row has no
 * portfolioId and keys by traderUid). Each key is prefixed with its path so the
 * two key spaces never meet.
 */
function signedBoundaryRowKey(
  row: unknown,
  declaration: LeaderboardExhaustionDeclaration,
  index: number
): string {
  const primary = exhaustionPayloadPath(row, declaration.row_key_path)
  const fallback = declaration.row_key_fallback_path
  const path =
    (primary === undefined || primary === null) && fallback !== undefined
      ? fallback
      : declaration.row_key_path
  return `${path.join('.')}:${exhaustionRowKey(row, path, index)}`
}

const SIGNED_BOUNDARY_DECIMAL = /^-?[0-9]+(\.[0-9]+)?$/

/**
 * signed_boundary row value: the one column of the row's column list whose
 * code is the declared one, read as a decimal string or a number. A row
 * without exactly one such column, or with a value that is not a finite
 * decimal, fails the page: the page cannot be judged.
 */
function signedBoundaryRowValue(
  row: unknown,
  column: Extract<
    LeaderboardExhaustionDeclaration['end_signal'],
    { kind: 'signed_boundary' }
  >['value_column'],
  index: number
): number {
  const columns = exhaustionPayloadPath(row, column.list_path)
  const matches = Array.isArray(columns)
    ? columns.filter(
        (entry) => exhaustionPayloadPath(entry, column.match_path) === column.match_value
      )
    : []
  if (matches.length !== 1) {
    throw new TypeError(
      `[ingest] signed_boundary row ${index + 1} must carry exactly one ${column.match_value} column`
    )
  }
  const raw = exhaustionPayloadPath(matches[0], column.value_path)
  const value =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && SIGNED_BOUNDARY_DECIMAL.test(raw)
        ? Number(raw)
        : Number.NaN
  if (!Number.isFinite(value)) {
    throw new TypeError(
      `[ingest] signed_boundary row ${index + 1} ${column.match_value} must be a finite decimal`
    )
  }
  return value
}

/**
 * The facts of one success page of a signed_boundary segment, and its last
 * row's value (the next page's `previousValue`; unchanged on an empty page).
 */
function signedBoundarySegmentPageFacts(
  declaration: LeaderboardExhaustionDeclaration,
  segment: SignedBoundarySegment,
  payload: unknown,
  rowCount: number,
  previousValue: number | null
): {
  facts: Omit<SignedBoundarySegmentPage, 'request_sha256' | 'response_sha256'>
  lastValue: number | null
} {
  const signal = declaration.end_signal
  if (signal.kind !== 'signed_boundary') {
    throw new TypeError('[ingest] a segment is read only under a signed_boundary declaration')
  }
  const list = exhaustionPayloadPath(payload, declaration.list_path)
  if (!Array.isArray(list) || list.length !== rowCount) {
    throw new TypeError(
      `[ingest] signed_boundary row array ${declaration.list_path.join('.') || '(payload root)'} must hold the page rows`
    )
  }
  const rows = list.map((row, index) => ({
    key: signedBoundaryRowKey(row, declaration, index),
    value: signedBoundaryRowValue(row, signal.value_column, index),
  }))
  const scope = signedBoundaryPageFacts(segment, rows, previousValue)
  const identityPath = declaration.identity_merge?.identity_path ?? null
  const inScopeIdentities =
    identityPath === null
      ? null
      : list.flatMap((row, index) =>
          signedBoundaryInScope(segment, rows[index].value)
            ? [exhaustionRowKey(row, identityPath, index)]
            : []
        )
  return {
    facts: {
      row_count: rowCount,
      row_keys_sha256: strictCanonicalSha256(rows.map((row) => row.key)),
      in_scope_rows: scope.in_scope_rows,
      leading_in_scope_rows: scope.leading_in_scope_rows,
      order_breaks: scope.order_breaks,
      in_scope_keys_sha256: strictCanonicalSha256(scope.in_scope_keys),
      in_scope_keys: scope.in_scope_keys,
      in_scope_identities: inScopeIdentities,
    },
    lastValue: rows.length === 0 ? previousValue : rows[rows.length - 1].value,
  }
}

/**
 * Collect one numeric Tier-A board without losing the evidence needed to
 * distinguish natural completion from caller/safety truncation. This helper
 * does not publish or assess rank eligibility; it only returns captured facts.
 */
export async function captureNumericLeaderboard(
  opts: CaptureNumericLeaderboardOptions
): Promise<NumericLeaderboardCapture> {
  const { session, fetcher, buildRequest, projectPublicRequest, extractMeta, isDegenerate } = opts
  const safetyPageCap = opts.safetyPageCap ?? 5_000
  const callerPageCap = opts.callerPageCap ?? null
  const pageSize = opts.pageSize
  const pageBinding = canonicalFrozenSnapshot(opts.pageBinding) as LeaderboardNumericPageBinding
  const now = opts.now ?? (() => new Date().toISOString())
  const transportRetryDelaysMs = opts.transportRetryDelaysMs ?? TRANSPORT_RETRY_DELAYS_MS
  for (const delay of transportRetryDelaysMs) assertSafeInteger(delay, 'transport retry delay', 0)
  const sleep =
    opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const exhaustion =
    opts.exhaustion === undefined || opts.exhaustion === null
      ? null
      : (canonicalFrozenSnapshot(
          leaderboardExhaustionDeclarationSchema.parse(opts.exhaustion)
        ) as LeaderboardExhaustionDeclaration)
  const segment = opts.segment ?? null
  if (segment !== null && segment !== 1 && segment !== 2) {
    throw new TypeError('[ingest] a signed_boundary segment is 1 or 2')
  }
  if ((exhaustion?.end_signal.kind === 'signed_boundary') !== (segment !== null)) {
    // A two-segment board is not one numeric page sequence (#715): each of its
    // segments is read on its own (capturePartitionedNumericLeaderboard).
    throw new TypeError(
      segment === null
        ? '[ingest] signed_boundary is not captured as one page sequence'
        : '[ingest] a segment is read only under a signed_boundary declaration'
    )
  }
  if (
    (exhaustion?.end_signal.kind === 'short_page' ||
      exhaustion?.end_signal.kind === 'reported_total_pages') &&
    pageSize === null
  ) {
    throw new TypeError(
      `[ingest] ${exhaustion.end_signal.kind} exhaustion requires the capture page size`
    )
  }

  assertSafeInteger(safetyPageCap, 'safety page cap', 1)
  if (callerPageCap !== null) assertSafeInteger(callerPageCap, 'caller page cap', 1)
  if (pageSize !== null) assertSafeInteger(pageSize, 'page size', 1)
  if (pageBinding.location === 'query_offset' && pageBinding.page_size !== pageSize) {
    throw new TypeError(
      '[ingest] public request page offset binding page size must match capture page size'
    )
  }

  const sourcePages: CapturedLeaderboardSourcePage[] = []
  const parsePages: RawPage[] = []
  const parseSourceOrdinals: number[] = []
  const populationReport: ConsistentReport = { value: null, conflicting: false }
  const pageCountReport: ConsistentReport = { value: null, conflicting: false }
  let rowsSeen = 0
  const exhaustionPages: Array<
    ExhaustionPageFacts & { requestSha256: string; responseSha256: string; rowCount: number }
  > = []
  // signed_boundary: the segment's page facts, and its last row value so far.
  const segmentPages: SignedBoundarySegmentPage[] = []
  let segmentLastValue: number | null = null
  let firstPagePayload: unknown = null
  let reread: NonNullable<
    Extract<
      LeaderboardExhaustionCompleteness['board_version'],
      { kind: 'first_page_reread' }
    >['reread']
  > | null = null
  const reportedTotals = () => {
    // Every page with rows of a reported_total_drift capture carries a total.
    const totals = exhaustionPages.flatMap((page) =>
      page.reportedTotal === null ? [] : [page.reportedTotal]
    )
    if (totals.length === 0) return { min: 0, max: 0, last: 0 }
    return { min: Math.min(...totals), max: Math.max(...totals), last: totals[totals.length - 1] }
  }
  /**
   * reported_total_pages: the page count page one's total implies,
   * ceil(total / page size); null until page one reported a total.
   */
  const totalDerivedPageCount = (): number | null => {
    if (exhaustion?.end_signal.kind !== 'reported_total_pages' || pageSize === null) return null
    const total = exhaustionPages[0]?.endSignalValue
    return typeof total === 'number' ? Math.ceil(total / pageSize) : null
  }
  const completenessEvidence = (): LeaderboardExhaustionCompleteness | null => {
    // A segment's evidence is not a board's completeness block (see segmentEvidence).
    if (segment !== null) return null
    if (exhaustion === null || exhaustionPages.length !== sourcePages.length) return null
    const keys = exhaustionPages.flatMap((page) => page.rowKeys)
    const distinct = new Set(keys).size
    // identity_merge: rows of one identity beyond its first are merged into
    // its best-ranked row downstream. A row key under two identities makes
    // the identities exceed the rows; merged_rows then cannot match and the
    // proof refuses.
    const identities =
      exhaustion.identity_merge === undefined
        ? null
        : new Set(exhaustionPages.flatMap((page) => page.identityKeys ?? [])).size
    // ranked_snapshot: timestamps and ranks over every row, placeholders included.
    const rankedSnapshot = (() => {
      if (exhaustion.ranked_snapshot === undefined) return null
      const timestamps = exhaustionPages.flatMap((page) => page.rankedSnapshot?.timestamps ?? [])
      const ranks = exhaustionPages.flatMap((page) => page.rankedSnapshot?.ranks ?? [])
      return {
        placeholder_rows: exhaustionPages.reduce(
          (sum, page) => sum + (page.rankedSnapshot?.placeholderRows ?? 0),
          0
        ),
        snapshot_timestamps: new Set(timestamps).size,
        latest_timestamp: timestamps.length === 0 ? 0 : Math.max(...timestamps),
        rank_min: ranks.length === 0 ? 0 : Math.min(...ranks),
        rank_max: ranks.length === 0 ? 0 : Math.max(...ranks),
        distinct_ranks: new Set(ranks).size,
      }
    })()
    return {
      data_contract: LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
      declaration: exhaustion,
      pages: exhaustionPages.map((page, index) => ({
        ordinal: index + 1,
        request_sha256: page.requestSha256,
        response_sha256: page.responseSha256,
        row_count: page.rowCount,
        row_keys_sha256: page.rowKeysSha256,
        end_signal_value: page.endSignalValue,
        version_token_sha256: page.versionTokenSha256,
      })),
      row_keys: { observed: keys.length, distinct, duplicate: keys.length - distinct },
      ...(identities === null
        ? {}
        : {
            identity_merge: {
              identities,
              merged_rows: Math.max(0, distinct - identities),
            },
          }),
      ...(rankedSnapshot === null ? {} : { ranked_snapshot: rankedSnapshot }),
      board_version:
        exhaustion.board_version.kind === 'token'
          ? { kind: 'token' }
          : exhaustion.board_version.kind === 'first_page_reread'
            ? { kind: 'first_page_reread', reread }
            : { kind: 'reported_total_drift', reported_totals: reportedTotals() },
    }
  }
  const finish = (
    terminationReason: NumericLeaderboardTerminationReason
  ): NumericLeaderboardCapture => {
    const completeness = terminationReason === 'upstream_error' ? null : completenessEvidence()
    const segmentEvidence: SignedBoundarySegmentCapture | null =
      segment !== null &&
      terminationReason !== 'upstream_error' &&
      segmentPages.length === sourcePages.length
        ? { segment, pages: [...segmentPages] }
        : null
    return deepFreezeJson({
      sourcePages: [...sourcePages],
      parsePages: [...parsePages],
      terminationReason,
      captureConfig: {
        caller_page_cap: callerPageCap,
        safety_page_cap: safetyPageCap,
      },
      parserTransformation: {
        kind: 'identity_projection',
        source_page_ordinals: [...parseSourceOrdinals],
      },
      ...(completeness ? { completeness } : {}),
      ...(segmentEvidence ? { signedBoundarySegment: segmentEvidence } : {}),
    }) as NumericLeaderboardCapture
  }
  /**
   * first_page_reread: after a natural end, request page one again. A failed
   * re-read leaves stability unproven (reread null), never a thrown capture.
   */
  const finishExhausted = async (
    terminationReason: NumericLeaderboardTerminationReason
  ): Promise<NumericLeaderboardCapture> => {
    if (exhaustion?.board_version.kind === 'first_page_reread') {
      throwIfCaptureCancelled(opts.signal)
      const template = canonicalRequestTemplate(buildRequest(1, { firstPagePayload }))
      const publicRequest = leaderboardPublicRequestProjection(
        projectPublicRequest(template, 1),
        pageBinding
      )
      assertPublicProjectionOfActualRequest(template, publicRequest)
      try {
        const fetched = await session.paced(async () => {
          throwIfCaptureCancelled(opts.signal)
          return fetcher(template)
        })
        throwIfCaptureCancelled(opts.signal)
        const json = canonicalFrozenSnapshot(fetched.json)
        const ok =
          Number.isSafeInteger(fetched.status) && fetched.status >= 200 && fetched.status <= 299
        const meta = ok ? extractMeta(json, 1) : null
        const facts = meta ? exhaustionPageFacts(exhaustion, json, meta.rowCount) : null
        reread = facts
          ? {
              request_sha256: strictCanonicalSha256(publicRequest),
              response_sha256: strictCanonicalSha256(json),
              http_status: fetched.status,
              row_keys_sha256: facts.rowKeysSha256,
            }
          : null
      } catch {
        throwIfCaptureCancelled(opts.signal)
        reread = null
      }
    }
    return finish(terminationReason)
  }

  for (let pageIndex = 1; pageIndex <= safetyPageCap; pageIndex += 1) {
    throwIfCaptureCancelled(opts.signal)
    const template = canonicalRequestTemplate(buildRequest(pageIndex, { firstPagePayload }))
    const publicRequest = leaderboardPublicRequestProjection(
      projectPublicRequest(template, pageIndex),
      pageBinding
    )
    assertPublicProjectionOfActualRequest(template, publicRequest)
    if (publicRequest.request_page_index !== pageIndex) {
      throw new TypeError('[ingest] actual request page index must match the capture page index')
    }
    const requestSha256 = strictCanonicalSha256(publicRequest)
    const paginationPosition: NumericPaginationPosition = {
      kind: 'page_index',
      request_page_index: pageIndex,
    }

    let status: number
    let payload: unknown
    const fetcherFailure: { caught: boolean; cause: unknown } = {
      caught: false,
      cause: undefined,
    }
    try {
      const requestPage = () =>
        session.paced(async () => {
          throwIfCaptureCancelled(opts.signal)
          let fetched: JsonResponse
          try {
            fetched = await fetcher(template)
            throwIfCaptureCancelled(opts.signal)
          } catch (cause) {
            // Remember the exact rejected value without wrapping it inside the
            // paced callback. Rate/circuit accounting must observe the original
            // transport failure; the durable capture wrapper is added outside.
            fetcherFailure.caught = true
            fetcherFailure.cause = cause
            throw cause
          }
          assertSafeInteger(fetched.status, 'HTTP status', 1)
          if (fetched.status < 100 || fetched.status > 599) {
            throw new TypeError('[ingest] HTTP status must be between 100 and 599')
          }
          const responseJson = canonicalFrozenSnapshot(fetched.json)
          if (isBlockedStatus(fetched.status)) {
            throw new CapturedBlockedHttpResponseError(
              fetched.status,
              responseJson,
              publicRequest.url,
              fetched.challenge ?? null
            )
          }
          if (fetched.status < 200 || fetched.status >= 300) {
            throw new CapturedHttpResponseError(fetched.status, responseJson, publicRequest.url)
          }
          return { status: fetched.status, payload: responseJson }
        })
      let response: Awaited<ReturnType<typeof requestPage>>
      for (let transportAttempt = 0; ; transportAttempt += 1) {
        fetcherFailure.caught = false
        fetcherFailure.cause = undefined
        try {
          response = await requestPage()
          break
        } catch (error) {
          throwIfCaptureCancelled(opts.signal)
          // Only the fetcher's own rejection: no HTTP response exists, so
          // nothing was captured for this page position.
          const transportRejected = fetcherFailure.caught && error === fetcherFailure.cause
          if (!transportRejected || transportAttempt >= transportRetryDelaysMs.length) throw error
          console.warn(
            `[ingest] leaderboard page ${pageIndex} transport failure, retry ` +
              `${transportAttempt + 1}/${transportRetryDelaysMs.length}: ` +
              (error instanceof Error ? error.message : String(error))
          )
          await sleep(transportRetryDelaysMs[transportAttempt])
          throwIfCaptureCancelled(opts.signal)
        }
      }
      throwIfCaptureCancelled(opts.signal)
      status = response.status
      payload = response.payload
    } catch (error) {
      throwIfCaptureCancelled(opts.signal)
      const failure = capturedHttpFailure(error)
      if (!failure) {
        const fetcherRejected = fetcherFailure.caught && error === fetcherFailure.cause
        if (!fetcherRejected && !(error instanceof CircuitOpenError)) throw error
        const transportError =
          error instanceof Error
            ? error
            : new Error(`[ingest] leaderboard transport failed: ${String(error)}`)
        throw new LeaderboardCaptureUpstreamError(
          null,
          publicRequest.url,
          finish('upstream_error'),
          transportError
        )
      }

      const rawPage: RawPage = Object.freeze({
        pageIndex,
        payload: failure.responseJson,
        url: publicRequest.url,
        fetchedAt: canonicalTimestamp(now),
      })
      sourcePages.push({
        rawPage,
        sourceRowCount: 0,
        requestSha256,
        httpStatus: failure.status,
        paginationPosition,
        sourceReports: {
          population: { state: 'not_reported' },
          page_count: { state: 'not_reported' },
          current_page: { state: 'not_reported' },
          page_size: { state: 'not_reported' },
        },
      })
      throw new LeaderboardCaptureUpstreamError(
        failure.status,
        publicRequest.url,
        finish('upstream_error'),
        failure
      )
    }

    const rawPage: RawPage = Object.freeze({
      pageIndex,
      payload,
      url: publicRequest.url,
      fetchedAt: canonicalTimestamp(now),
    })

    let meta: NumericLeaderboardPageMeta
    try {
      const extractedMeta = extractMeta(payload, pageIndex)
      meta = {
        rowCount: extractedMeta.rowCount,
        reportedPopulation: extractedMeta.reportedPopulation,
        reportedPageCount: extractedMeta.reportedPageCount,
        reportedCurrentPage: extractedMeta.reportedCurrentPage,
        reportedPageSize: extractedMeta.reportedPageSize,
      }
      assertSafeInteger(meta.rowCount, 'source row count', 0)
      assertOptionalReport(meta.reportedPopulation, 'reported population')
      assertOptionalReport(meta.reportedPageCount, 'reported page count')
      assertOptionalReport(meta.reportedCurrentPage, 'reported current page')
      assertOptionalReport(meta.reportedPageSize, 'reported page size')
      if (exhaustion !== null) {
        // A live board's total is drift evidence (read at the declared path),
        // never a population claim: the board is proven complete by exhaustion.
        if (exhaustion.board_version.kind === 'reported_total_drift') {
          meta.reportedPopulation = null
        }
        if (meta.reportedPopulation !== null) {
          throw new TypeError(
            '[ingest] an exhausted capture must not report a population; use the total mode'
          )
        }
        if (segment !== null) {
          const read = signedBoundarySegmentPageFacts(
            exhaustion,
            segment,
            payload,
            meta.rowCount,
            segmentLastValue
          )
          segmentPages.push({
            request_sha256: requestSha256,
            response_sha256: strictCanonicalSha256(payload),
            ...read.facts,
          })
          segmentLastValue = read.lastValue
        } else {
          const facts = exhaustionPageFacts(exhaustion, payload, meta.rowCount)
          if (exhaustion.end_signal.kind === 'page_count') {
            // The declared page-count path is the page-count report.
            if (
              meta.reportedPageCount !== null &&
              meta.reportedPageCount !== facts.endSignalValue
            ) {
              throw new TypeError(
                '[ingest] exhausted capture page count disagrees with the page meta'
              )
            }
            meta.reportedPageCount = facts.endSignalValue as number
          }
          exhaustionPages.push({
            ...facts,
            requestSha256,
            responseSha256: strictCanonicalSha256(payload),
            rowCount: meta.rowCount,
          })
        }
      }
    } catch (cause) {
      const validationError =
        cause instanceof Error
          ? cause
          : new Error(`[ingest] leaderboard response validation failed: ${String(cause)}`)
      sourcePages.push({
        rawPage,
        sourceRowCount: 0,
        requestSha256,
        httpStatus: status,
        paginationPosition,
        sourceReports: {
          population: { state: 'not_reported' },
          page_count: { state: 'not_reported' },
          current_page: { state: 'not_reported' },
          page_size: { state: 'not_reported' },
        },
      })
      throw new LeaderboardCaptureUpstreamError(
        status,
        publicRequest.url,
        finish('upstream_error'),
        validationError
      )
    }
    addReport(populationReport, meta.reportedPopulation)
    addReport(pageCountReport, meta.reportedPageCount)

    sourcePages.push({
      rawPage,
      sourceRowCount: meta.rowCount,
      requestSha256,
      httpStatus: status,
      paginationPosition,
      sourceReports: {
        population: reportEvidence(meta.reportedPopulation),
        page_count: reportEvidence(meta.reportedPageCount),
        current_page: reportEvidence(meta.reportedCurrentPage),
        page_size: reportEvidence(meta.reportedPageSize),
      },
    })

    if (pageIndex === 1) firstPagePayload = payload

    // reported_total_pages: the board hides rows after pagination, so a page
    // inside the derived page count may be empty without ending the board.
    const derivedPageCount = totalDerivedPageCount()
    if (meta.rowCount === 0) {
      if (derivedPageCount !== null && pageIndex <= derivedPageCount) {
        if (
          callerPageCap !== null &&
          callerPageCap <= safetyPageCap &&
          pageIndex >= callerPageCap
        ) {
          return finish('caller_limit')
        }
        if (pageIndex >= safetyPageCap) {
          return finish('safety_limit')
        }
        continue
      }
      return exhaustion ? finishExhausted('empty_page') : finish('empty_page')
    }

    if (isDegenerate?.(payload)) {
      return finish('degenerate_page')
    }
    // Rows past the page count the board's own total implies: the total does
    // not describe this board, so no page past it is safe to parse.
    if (derivedPageCount !== null && pageIndex > derivedPageCount) {
      return finish('degenerate_page')
    }

    rowsSeen += meta.rowCount
    assertSafeInteger(rowsSeen, 'cumulative source row count', 0)
    parsePages.push(rawPage)
    parseSourceOrdinals.push(sourcePages.length)

    if (segment !== null) {
      // A segment ends on the page holding its boundary: a row out of the
      // segment's scope. A short page before any boundary ends the read too,
      // without one (the proof then refuses: the segment never left its scope).
      const last = segmentPages[segmentPages.length - 1]
      if (last.leading_in_scope_rows < last.row_count) {
        return finish(SIGNED_BOUNDARY_TERMINATION_REASON)
      }
      if (pageSize !== null && meta.rowCount < pageSize) {
        return finish('short_page')
      }
      if (callerPageCap !== null && callerPageCap <= safetyPageCap && pageIndex >= callerPageCap) {
        return finish('caller_limit')
      }
      if (pageIndex >= safetyPageCap) {
        return finish('safety_limit')
      }
      continue
    }

    if (exhaustion !== null) {
      // Exhausted mode ends only on the declared end signal (or its short page).
      const endSignal = exhaustion.end_signal
      const endValue = exhaustionPages[exhaustionPages.length - 1].endSignalValue
      if (
        endSignal.kind === 'flag' &&
        endSignal.end_values.some((end) => Object.is(end, endValue))
      ) {
        return finishExhausted('cursor_exhausted')
      }
      if (
        endSignal.kind === 'page_count' &&
        typeof endValue === 'number' &&
        pageIndex >= endValue
      ) {
        return finishExhausted('reported_page_count_reached')
      }
      if (endSignal.kind === 'short_page' && pageSize !== null && meta.rowCount < pageSize) {
        return finishExhausted('short_page')
      }
      // reported_total_pages reads on through page N + 1, which must be empty
      // (handled above); a short page inside the derived count is not the end.
      if (callerPageCap !== null && callerPageCap <= safetyPageCap && pageIndex >= callerPageCap) {
        return finish('caller_limit')
      }
      if (pageIndex >= safetyPageCap) {
        return finish('safety_limit')
      }
      continue
    }

    if (
      !populationReport.conflicting &&
      populationReport.value !== null &&
      rowsSeen >= populationReport.value
    ) {
      return finish('reported_population_reached')
    }
    if (
      !pageCountReport.conflicting &&
      pageCountReport.value !== null &&
      pageIndex === pageCountReport.value
    ) {
      return finish('reported_page_count_reached')
    }
    if (pageSize !== null && meta.rowCount < pageSize) {
      return finish('short_page')
    }
    if (callerPageCap !== null && callerPageCap <= safetyPageCap && pageIndex >= callerPageCap) {
      return finish('caller_limit')
    }
    if (pageIndex >= safetyPageCap) {
      return finish('safety_limit')
    }
  }

  throw new Error('[ingest] numeric leaderboard capture exited without a termination reason')
}

interface PreparedPartitionedNumericCapture {
  partitionId: string
  pageSize: number
  captureConfig: BuildLeaderboardAcquisitionManifestInput['capture_config']
  input: CapturePartitionedNumericLeaderboardPartition
}

interface PartitionReportAggregate {
  state: 'consistent' | 'conflicting' | 'unknown'
  value: number | null
}

interface PartitionedCaptureState {
  sourcePages: CapturedPartitionedNumericLeaderboardSourcePage[]
  parsePages: RawPage[]
  parserSourceOrdinals: number[]
  parserPageBindings: LeaderboardPartitionedNumericParserPageBinding[]
  topologyPartitions: LeaderboardPartitionedNumericCaptureTopology['partitions']
  completed: Array<{ capture: NumericLeaderboardCapture; pageSize: number }>
}

const CANONICAL_PARTITION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

function safeCaptureSum(values: readonly number[], label: string): number {
  let total = 0
  for (const value of values) {
    total += value
    assertSafeInteger(total, label, 0)
  }
  return total
}

function preparePartitionedNumericCapture(opts: CapturePartitionedNumericLeaderboardOptions): {
  partitions: PreparedPartitionedNumericCapture[]
  captureConfig: BuildLeaderboardAcquisitionManifestInput['capture_config']
  exhaustion: LeaderboardExhaustionDeclaration | null
} {
  if (!Array.isArray(opts.partitions) || opts.partitions.length < 2) {
    throw new TypeError('[ingest] partitioned numeric capture requires at least two partitions')
  }
  const exhaustion =
    opts.exhaustion === undefined || opts.exhaustion === null
      ? null
      : (canonicalFrozenSnapshot(
          leaderboardExhaustionDeclarationSchema.parse(opts.exhaustion)
        ) as LeaderboardExhaustionDeclaration)
  if (exhaustion !== null && exhaustion.end_signal.kind !== 'signed_boundary') {
    throw new TypeError('[ingest] a partitioned capture declares only signed_boundary exhaustion')
  }
  // signed_boundary: exactly its two segments, descending then ascending.
  const segments = opts.partitions.map((partition) => partition.segment ?? null)
  if (
    exhaustion === null
      ? segments.some((segment) => segment !== null)
      : segments.length !== 2 || segments[0] !== 1 || segments[1] !== 2
  ) {
    throw new TypeError(
      '[ingest] signed_boundary partitions are exactly segment 1 then segment 2, and only under its declaration'
    )
  }

  const ids = new Set<string>()
  let sharedPageSize: number | null = null
  const partitions = opts.partitions.map((input, index) => {
    if (!CANONICAL_PARTITION_ID.test(input.partitionId)) {
      throw new TypeError(`[ingest] partition ${index + 1} id must be canonical`)
    }
    if (ids.has(input.partitionId)) {
      throw new TypeError(`[ingest] duplicate partition id ${input.partitionId}`)
    }
    ids.add(input.partitionId)

    assertSafeInteger(input.pageSize, `partition ${input.partitionId} page size`, 1)
    if (sharedPageSize === null) sharedPageSize = input.pageSize
    else if (input.pageSize !== sharedPageSize) {
      throw new TypeError('[ingest] partitioned numeric capture requires one shared page size')
    }

    const safetyPageCap = input.safetyPageCap ?? 5_000
    const callerPageCap = input.callerPageCap ?? null
    assertSafeInteger(safetyPageCap, `partition ${input.partitionId} safety page cap`, 1)
    if (callerPageCap !== null) {
      assertSafeInteger(callerPageCap, `partition ${input.partitionId} caller page cap`, 1)
    }
    if (
      input.pageBinding.location === 'query_offset' &&
      input.pageBinding.page_size !== input.pageSize
    ) {
      throw new TypeError(
        '[ingest] public request page offset binding page size must match capture page size'
      )
    }

    return {
      partitionId: input.partitionId,
      pageSize: input.pageSize,
      captureConfig: {
        caller_page_cap: callerPageCap,
        safety_page_cap: safetyPageCap,
      },
      input,
    }
  })

  const callerCaps = partitions.map((partition) => partition.captureConfig.caller_page_cap)
  return {
    partitions,
    captureConfig: {
      caller_page_cap: callerCaps.every((cap) => cap !== null)
        ? safeCaptureSum(callerCaps as number[], 'partitioned caller page cap')
        : null,
      safety_page_cap: safeCaptureSum(
        partitions.map((partition) => partition.captureConfig.safety_page_cap),
        'partitioned safety page cap'
      ),
    },
    exhaustion,
  }
}

function aggregatePartitionReport(
  capture: NumericLeaderboardCapture,
  field: 'population' | 'page_count'
): PartitionReportAggregate {
  const values = capture.sourcePages.flatMap((page) => {
    const report = page.sourceReports[field]
    return report.state === 'reported' ? [report.value] : []
  })
  if (values.length === 0) return { state: 'unknown', value: null }
  if (new Set(values).size !== 1) return { state: 'conflicting', value: null }
  return { state: 'consistent', value: values[0]! }
}

function partitionCaptureIsComplete(capture: NumericLeaderboardCapture, pageSize: number): boolean {
  const pages = capture.sourcePages
  const lastPage = pages.at(-1)
  if (
    !lastPage ||
    pages.some(
      (page, index) =>
        page.httpStatus < 200 ||
        page.httpStatus > 299 ||
        page.paginationPosition.request_page_index !== index + 1
    )
  ) {
    return false
  }

  const observed = safeCaptureSum(
    pages.map((page) => page.sourceRowCount),
    'partition observed row count'
  )
  const population = aggregatePartitionReport(capture, 'population')
  const pageCount = aggregatePartitionReport(capture, 'page_count')
  const localPageIndex = lastPage.paginationPosition.request_page_index
  const populationMatches =
    population.state === 'unknown' ||
    (population.state === 'consistent' && observed >= population.value!)
  const pageCountMatches =
    pageCount.state === 'unknown' ||
    (pageCount.state === 'consistent' &&
      (localPageIndex === pageCount.value ||
        (capture.terminationReason === 'empty_page' && localPageIndex === pageCount.value! + 1)))

  switch (capture.terminationReason) {
    case 'reported_population_reached':
      return population.state === 'consistent' && populationMatches && pageCountMatches
    case 'reported_page_count_reached':
      return pageCount.state === 'consistent' && pageCountMatches && populationMatches
    case 'short_page':
      return (
        lastPage.sourceRowCount > 0 &&
        lastPage.sourceRowCount < pageSize &&
        populationMatches &&
        pageCountMatches
      )
    case 'empty_page':
      return lastPage.sourceRowCount === 0 && populationMatches && pageCountMatches
    case 'cursor_exhausted': // partitions never declare exhaustion
    case 'degenerate_page':
    case 'caller_limit':
    case 'safety_limit':
    case 'upstream_error':
      return false
  }
}

function derivePartitionedCaptureTermination(
  completed: PartitionedCaptureState['completed']
): PartitionedNumericLeaderboardCapture['terminationReason'] {
  const reasons = completed.map(({ capture }) => capture.terminationReason)
  if (reasons.includes('upstream_error')) return 'upstream_error'
  if (reasons.includes('safety_limit')) return 'safety_limit'
  if (reasons.includes('caller_limit')) return 'caller_limit'
  if (reasons.includes('degenerate_page')) return 'degenerate_page'

  const populationReports = completed.map(({ capture }) =>
    aggregatePartitionReport(capture, 'population')
  )
  if (
    completed.length > 0 &&
    completed.every(({ capture, pageSize }) => partitionCaptureIsComplete(capture, pageSize)) &&
    populationReports.every((report) => report.state === 'consistent' && report.value !== null)
  ) {
    safeCaptureSum(
      populationReports.map((report) => report.value!),
      'partitioned population report sum'
    )
    return 'reported_population_reached'
  }

  const first = reasons[0]
  return first && reasons.every((reason) => reason === first) ? first : 'unknown'
}

function appendPartitionCapture(
  state: PartitionedCaptureState,
  partition: PreparedPartitionedNumericCapture,
  partitionIndex: number,
  capture: NumericLeaderboardCapture,
  signedBoundary: boolean
): void {
  if (strictCanonicalJson(capture.captureConfig) !== strictCanonicalJson(partition.captureConfig)) {
    throw new TypeError('[ingest] partition capture config changed after preflight')
  }

  const sourceStart = state.sourcePages.length
  const partitionSourceOrdinals: number[] = []
  for (const [localIndex, page] of capture.sourcePages.entries()) {
    if (
      page.rawPage.pageIndex !== localIndex + 1 ||
      page.paginationPosition.request_page_index !== localIndex + 1
    ) {
      throw new TypeError('[ingest] numeric partition source pages must be contiguous from one')
    }
    const globalOrdinal = state.sourcePages.length + 1
    const rawPage: RawPage = Object.freeze({
      pageIndex: globalOrdinal,
      payload: page.rawPage.payload,
      url: page.rawPage.url,
      fetchedAt: page.rawPage.fetchedAt,
    })
    state.sourcePages.push({
      rawPage,
      sourceRowCount: page.sourceRowCount,
      requestSha256: page.requestSha256,
      httpStatus: page.httpStatus,
      paginationPosition: {
        kind: 'partitioned_page_index',
        partition_ordinal: partitionIndex + 1,
        partition_id: partition.partitionId,
        request_page_index: localIndex + 1,
      },
      sourceReports: page.sourceReports,
    })
    partitionSourceOrdinals.push(globalOrdinal)
  }

  if (capture.parserTransformation.source_page_ordinals.length !== capture.parsePages.length) {
    throw new TypeError('[ingest] numeric partition parser pages require exact source bindings')
  }
  const partitionParserOrdinals: number[] = []
  let previousLocalSourceOrdinal = 0
  for (const [
    parserIndex,
    localSourceOrdinal,
  ] of capture.parserTransformation.source_page_ordinals.entries()) {
    const localSourcePage = capture.sourcePages[localSourceOrdinal - 1]
    const parsePage = capture.parsePages[parserIndex]
    if (
      localSourceOrdinal <= previousLocalSourceOrdinal ||
      !localSourcePage ||
      !parsePage ||
      strictCanonicalJson(localSourcePage.rawPage) !== strictCanonicalJson(parsePage)
    ) {
      throw new TypeError('[ingest] numeric partition parser projection is not canonical')
    }
    previousLocalSourceOrdinal = localSourceOrdinal

    const sourcePageOrdinal = sourceStart + localSourceOrdinal
    const sourcePage = state.sourcePages[sourcePageOrdinal - 1]
    if (!sourcePage) {
      throw new TypeError('[ingest] numeric partition parser source ordinal is out of range')
    }
    const binding: LeaderboardPartitionedNumericParserPageBinding = {
      source_page_ordinal: sourcePageOrdinal,
      partition_ordinal: partitionIndex + 1,
      partition_id: partition.partitionId,
      request_page_index: localSourcePage.paginationPosition.request_page_index,
      request_page_size: partition.pageSize,
    }
    state.parserSourceOrdinals.push(sourcePageOrdinal)
    state.parserPageBindings.push(binding)
    state.parsePages.push(projectPartitionedNumericParserPage(sourcePage.rawPage, binding))
    partitionParserOrdinals.push(state.parsePages.length)
  }

  const terminationReason = capture.terminationReason
  // Only a signed_boundary segment ends on its boundary (cursor_exhausted).
  if (terminationReason === 'cursor_exhausted' && !signedBoundary) {
    throw new TypeError('[ingest] partitioned numeric capture cannot end on an exhaustion signal')
  }
  state.topologyPartitions.push({
    partition_id: partition.partitionId,
    source_page_ordinals: partitionSourceOrdinals,
    parser_page_ordinals: partitionParserOrdinals,
    termination_reason: terminationReason,
    capture_config: partition.captureConfig,
  })
  state.completed.push({ capture, pageSize: partition.pageSize })
}

/**
 * Capture independent numeric partitions in canonical declaration order. The
 * source payload remains the exact upstream JSON; only RawPage.pageIndex is
 * reassigned for storage, while deterministic parser envelopes carry the
 * partition-local request identity.
 */
export async function capturePartitionedNumericLeaderboard(
  opts: CapturePartitionedNumericLeaderboardOptions
): Promise<PartitionedNumericLeaderboardCapture> {
  const prepared = preparePartitionedNumericCapture(opts)
  const state: PartitionedCaptureState = {
    sourcePages: [],
    parsePages: [],
    parserSourceOrdinals: [],
    parserPageBindings: [],
    topologyPartitions: [],
    completed: [],
  }

  const signedBoundary = prepared.exhaustion !== null
  const segmentCaptures: Array<SignedBoundarySegmentCapture | null> = []

  const finish = (
    terminationReason = derivePartitionedCaptureTermination(state.completed),
    completeness: LeaderboardExhaustionCompleteness | null = null
  ): PartitionedNumericLeaderboardCapture =>
    deepFreezeJson({
      sourcePages: [...state.sourcePages],
      parsePages: [...state.parsePages],
      terminationReason,
      captureConfig: prepared.captureConfig,
      parserTransformation: {
        kind: 'partitioned_numeric_projection',
        source_page_ordinals: [...state.parserSourceOrdinals],
        algorithm_contract: LEADERBOARD_PARTITIONED_NUMERIC_PARSER_PAGE_CONTRACT,
        page_bindings: [...state.parserPageBindings],
      },
      paginationTopology: {
        kind: 'partitioned_numeric',
        aggregation_contract: LEADERBOARD_PARTITIONED_NUMERIC_AGGREGATION_CONTRACT,
        rank_scope: 'partition_local_concatenated_for_storage',
        expected_partition_ids: prepared.partitions.map((partition) => partition.partitionId),
        partitions: [...state.topologyPartitions],
      },
      ...(completeness ? { completeness } : {}),
    }) as PartitionedNumericLeaderboardCapture

  for (const [partitionIndex, partition] of prepared.partitions.entries()) {
    throwIfCaptureCancelled(opts.signal)
    const { partitionId: _partitionId, segment, ...partitionInput } = partition.input
    try {
      const capture = await captureNumericLeaderboard({
        ...partitionInput,
        session: opts.session,
        fetcher: opts.fetcher,
        now: opts.now,
        transportRetryDelaysMs: opts.transportRetryDelaysMs,
        sleep: opts.sleep,
        signal: opts.signal,
        ...(signedBoundary ? { exhaustion: prepared.exhaustion, segment } : {}),
      })
      if (signedBoundary) segmentCaptures.push(capture.signedBoundarySegment ?? null)
      throwIfCaptureCancelled(opts.signal)
      appendPartitionCapture(state, partition, partitionIndex, capture, signedBoundary)
    } catch (cause) {
      throwIfCaptureCancelled(opts.signal)
      if (!(cause instanceof LeaderboardCaptureUpstreamError)) throw cause
      appendPartitionCapture(state, partition, partitionIndex, cause.capture, signedBoundary)
      for (const unattempted of prepared.partitions.slice(partitionIndex + 1)) {
        state.topologyPartitions.push({
          partition_id: unattempted.partitionId,
          source_page_ordinals: [],
          parser_page_ordinals: [],
          termination_reason: 'unknown',
          capture_config: unattempted.captureConfig,
        })
      }
      throw new LeaderboardCaptureUpstreamError<PartitionedNumericLeaderboardCapture>(
        cause.status,
        cause.publicUrl,
        finish('upstream_error'),
        cause.cause
      )
    }
  }

  if (!signedBoundary) return finish()
  const declaration = prepared.exhaustion!
  const rereads = await rereadSignedBoundarySegments(opts, prepared, declaration, state)
  return finish(
    undefined,
    signedBoundaryCompleteness(declaration, state.sourcePages, segmentCaptures, rereads)
  )
}

type SegmentReread = Extract<
  LeaderboardExhaustionCompleteness['board_version'],
  { kind: 'segment_reread' }
>['rereads'][number]

/**
 * After both segments: each segment's first page and, when it is another
 * page, its last page (the boundary page) are read again. An answered page is
 * recorded with its status (a non-2xx answer then holds no rows); a page that
 * fails before an answer or whose answer fails validation is left out, and
 * the proof refuses a capture with a re-read missing.
 */
async function rereadSignedBoundarySegments(
  opts: CapturePartitionedNumericLeaderboardOptions,
  prepared: ReturnType<typeof preparePartitionedNumericCapture>,
  declaration: LeaderboardExhaustionDeclaration,
  state: PartitionedCaptureState
): Promise<SegmentReread[]> {
  const rereads: SegmentReread[] = []
  for (const [partitionIndex, partition] of prepared.partitions.entries()) {
    const segment = partition.input.segment!
    const topology = state.topologyPartitions[partitionIndex]
    const pageCount = topology?.source_page_ordinals.length ?? 0
    if (pageCount === 0) continue
    const firstPagePayload =
      state.sourcePages[topology.source_page_ordinals[0] - 1]?.rawPage.payload ?? null
    const pageIndexes = pageCount === 1 ? [1] : [1, pageCount]
    for (const pageIndex of pageIndexes) {
      throwIfCaptureCancelled(opts.signal)
      const input = partition.input
      const pageBinding = canonicalFrozenSnapshot(
        input.pageBinding
      ) as LeaderboardNumericPageBinding
      const template = canonicalRequestTemplate(input.buildRequest(pageIndex, { firstPagePayload }))
      const publicRequest = leaderboardPublicRequestProjection(
        input.projectPublicRequest(template, pageIndex),
        pageBinding
      )
      assertPublicProjectionOfActualRequest(template, publicRequest)
      if (publicRequest.request_page_index !== pageIndex) {
        throw new TypeError('[ingest] actual request page index must match the re-read page index')
      }
      let fetched: JsonResponse
      try {
        fetched = await opts.session.paced(async () => {
          throwIfCaptureCancelled(opts.signal)
          return opts.fetcher(template)
        })
      } catch {
        throwIfCaptureCancelled(opts.signal)
        continue
      }
      throwIfCaptureCancelled(opts.signal)
      if (!Number.isSafeInteger(fetched.status) || fetched.status < 100 || fetched.status > 599) {
        continue
      }
      const json = canonicalFrozenSnapshot(fetched.json)
      const base = {
        segment,
        segment_page_index: pageIndex,
        request_sha256: strictCanonicalSha256(publicRequest),
        response_sha256: strictCanonicalSha256(json),
        http_status: fetched.status,
      }
      if (fetched.status < 200 || fetched.status > 299) {
        rereads.push({
          ...base,
          leading_in_scope_rows: 0,
          in_scope_keys_sha256: strictCanonicalSha256([]),
        })
        continue
      }
      try {
        const meta = input.extractMeta(json, pageIndex)
        assertSafeInteger(meta.rowCount, 'source row count', 0)
        const { facts } = signedBoundarySegmentPageFacts(
          declaration,
          segment,
          json,
          meta.rowCount,
          null
        )
        rereads.push({
          ...base,
          leading_in_scope_rows: facts.leading_in_scope_rows,
          in_scope_keys_sha256: facts.in_scope_keys_sha256,
        })
      } catch {
        throwIfCaptureCancelled(opts.signal)
      }
    }
  }
  return rereads
}

/**
 * The completeness block of a signed_boundary board over both segments, with
 * global page ordinals (segment 1's pages, then segment 2's). Null when a
 * segment lacks its page facts (a page was not a success answer) or fewer than
 * two re-reads were answered; the capture then carries no proof.
 */
function signedBoundaryCompleteness(
  declaration: LeaderboardExhaustionDeclaration,
  sourcePages: readonly CapturedPartitionedNumericLeaderboardSourcePage[],
  segmentCaptures: ReadonlyArray<SignedBoundarySegmentCapture | null>,
  rereads: SegmentReread[]
): LeaderboardExhaustionCompleteness | null {
  if (segmentCaptures.length !== 2 || segmentCaptures.some((capture) => capture === null)) {
    return null
  }
  const segments = segmentCaptures as SignedBoundarySegmentCapture[]
  const pages = segments.flatMap((capture) =>
    capture.pages.map((page, index) => ({ segment: capture.segment, index, page }))
  )
  if (pages.length !== sourcePages.length || rereads.length < 2) return null
  for (const [index, { page }] of pages.entries()) {
    const source = sourcePages[index]
    if (
      source.requestSha256 !== page.request_sha256 ||
      strictCanonicalSha256(source.rawPage.payload) !== page.response_sha256 ||
      source.sourceRowCount !== page.row_count
    ) {
      throw new TypeError('[ingest] signed_boundary page facts do not bind their source page')
    }
  }
  const keys = pages.flatMap(({ page }) => page.in_scope_keys)
  const distinct = new Set(keys).size
  const inScope = pages.reduce((sum, { page }) => sum + page.in_scope_rows, 0)
  const observed = pages.reduce((sum, { page }) => sum + page.row_count, 0)
  // identity_merge: one row per identity among the in-scope rows. A row key
  // under two identities makes the identities exceed the rows, so merged_rows
  // cannot match and the proof refuses.
  const identities =
    declaration.identity_merge === undefined
      ? null
      : new Set(pages.flatMap(({ page }) => page.in_scope_identities ?? [])).size
  return leaderboardExhaustionCompletenessSchema.parse({
    data_contract: LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT,
    declaration,
    pages: pages.map(({ segment, index, page }, ordinal) => ({
      ordinal: ordinal + 1,
      request_sha256: page.request_sha256,
      response_sha256: page.response_sha256,
      row_count: page.row_count,
      row_keys_sha256: page.row_keys_sha256,
      end_signal_value: null,
      version_token_sha256: null,
      segment,
      segment_page_index: index + 1,
      in_scope_rows: page.in_scope_rows,
      leading_in_scope_rows: page.leading_in_scope_rows,
      order_breaks: page.order_breaks,
      in_scope_keys_sha256: page.in_scope_keys_sha256,
    })),
    scope: { in_scope_rows: inScope, excluded_rows: observed - inScope },
    row_keys: { observed: keys.length, distinct, duplicate: keys.length - distinct },
    ...(identities === null
      ? {}
      : { identity_merge: { identities, merged_rows: Math.max(0, distinct - identities) } }),
    board_version: { kind: 'segment_reread', rereads },
  })
}

export interface ReplayPagedOptions {
  session: FetchSession
  fetcher: JsonFetcher
  /** Build the request for a 1-based page index (mutate page/cursor params). */
  buildRequest: (pageIndex: number) => ReplayRequestTemplate
  /** Extract row count + source-reported total from a payload. */
  extractMeta: (
    payload: unknown,
    requestPageIndex: number
  ) => { rowCount: number; reportedTotal: number | null }
  /** Expected page size (sources.page_size); null = stop only on empty page. */
  pageSize: number | null
  /** Degenerate-page predicate (spec §5.6 XT rule). */
  isDegenerate?: (payload: unknown) => boolean
  /** Consecutive degenerate pages before stopping (default 1). */
  degenerateStopAfter?: number
  /** Hard safety cap. */
  maxPages?: number
}

/**
 * Replay a paginated endpoint page by page. Yields RawPages; the caller
 * persists them to the RAW layer and parses afterwards. Randomized request
 * order within a page is NOT applied here (pagination must be sequential);
 * adapters randomize across traders instead (spec §4).
 */
export async function* replayPaged(opts: ReplayPagedOptions): AsyncGenerator<RawPage> {
  const {
    session,
    fetcher,
    buildRequest,
    extractMeta,
    pageSize,
    isDegenerate,
    degenerateStopAfter = 1,
    maxPages = 5_000,
  } = opts

  let reportedTotal: number | null = null
  let rowsSeen = 0
  let pagesFetched = 0
  let consecutiveDegenerate = 0
  let lastPageRowCount = 0

  for (let pageIndex = 1; pageIndex <= maxPages; pageIndex++) {
    const template = buildRequest(pageIndex)
    const payload = await replayJson(session, fetcher, template)

    pagesFetched += 1
    const meta = extractMeta(payload, pageIndex)
    if (meta.reportedTotal !== null) reportedTotal = meta.reportedTotal
    lastPageRowCount = meta.rowCount

    if (meta.rowCount === 0) break

    if (isDegenerate?.(payload)) {
      consecutiveDegenerate += 1
      if (consecutiveDegenerate >= degenerateStopAfter) break
    } else {
      consecutiveDegenerate = 0
      rowsSeen += meta.rowCount
      yield {
        pageIndex,
        payload,
        url: template.url,
        fetchedAt: new Date().toISOString(),
      }
    }

    // Natural end: a short page means there is no next page.
    if (pageSize !== null && meta.rowCount < pageSize) break
    // Reported-total end: we have everything the source claims to have.
    if (reportedTotal !== null && rowsSeen >= reportedTotal) break
  }

  // Completeness assertion (spec §5.6): the crawl must end naturally — last
  // page short or empty — OR cover the reported total. Ending on a FULL page
  // while short of the total means pagination was truncated (e.g. maxPages
  // hit, or the endpoint stopped advancing). A degenerate stop is legitimate
  // truncation (XT) — reportedTotal there is meaningless.
  const endedNaturally =
    lastPageRowCount === 0 || (pageSize !== null && lastPageRowCount < pageSize)
  if (
    reportedTotal !== null &&
    consecutiveDegenerate === 0 &&
    rowsSeen < reportedTotal &&
    !endedNaturally
  ) {
    throw new IncompleteCrawlError({ pagesFetched, pageSize, reportedTotal, rowsSeen })
  }
}
