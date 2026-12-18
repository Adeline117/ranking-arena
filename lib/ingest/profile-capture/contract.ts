/**
 * Per-source Tier-B profile capture contracts (attempt-bound profile evidence,
 * migration 20261116215328).
 *
 * A contract is the reviewed statement "for this source, the profile surface
 * is these endpoints, and these payload field paths supply these score-input
 * metrics". A profile value is publication evidence only when
 *   1. its source declares a contract here,
 *   2. the same contract document (by strict-canonical sha256) is registered in
 *      arena.profile_capture_contracts by a reviewed migration, and
 *   3. the capture helper (./capture.ts) proved, for one attempt, that the
 *      parser's value equals the value at the declared path of the RAW page.
 * A source without a contract keeps its profile crawl exactly as before; its
 * values are never attested, so publication treats them as unevidenced.
 */

import { BTCC_FUTURES_PROFILE_CAPTURE } from '../adapters/btcc/profile-capture-contract'
import { gtradePeakOpenCollateralRoiV1 } from '../adapters/gtrade/parsers'
import {
  GTRADE_PROFILE_CAPTURE,
  GTRADE_ROI_DERIVATION,
} from '../adapters/gtrade/profile-capture-contract'
import { BYBIT_COPYTRADE_PROFILE_CAPTURE } from '../adapters/bybit-copytrade/profile-capture-contract'
import { TOOBIT_FUTURES_PROFILE_CAPTURE } from '../adapters/toobit/profile-capture-contract'
import type { ParsedStats, RankingTimeframe } from '../core/types'
import { strictCanonicalSha256 } from '../strict-canonical-json'
import {
  BINANCE_FUTURES_PROFILE_CAPTURE,
  BINANCE_SPOT_PROFILE_CAPTURE,
} from '../adapters/binance/profile-capture-contract'
import {
  BLOFIN_FUTURES_PROFILE_CAPTURE,
  BLOFIN_SPOT_PROFILE_CAPTURE,
} from '../adapters/blofin/profile-capture-contract'
import { BITGET_CFD_PROFILE_CAPTURE } from '../adapters/bitget/profile-capture-contract'
import { BITGET_FUTURES_PROFILE_CAPTURE } from '../adapters/bitget/futures-profile-capture-contract'
import { BITGET_FUTURES_UTA_PROFILE_CAPTURE } from '../adapters/bitget/futures-uta-profile-capture-contract'
import {
  BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
  BITGET_BOTS_SPOT_PROFILE_CAPTURE,
} from '../adapters/bitget/bots-profile-capture-contract'
import { GATE_FUTURES_PROFILE_CAPTURE } from '../adapters/gate/profile-capture-contract'
import { MEXC_FUTURES_PROFILE_CAPTURE } from '../adapters/mexc/profile-capture-contract'
import { PHEMEX_FUTURES_PROFILE_CAPTURE } from '../adapters/phemex/profile-capture-contract'
import { XT_FUTURES_PROFILE_CAPTURE } from '../adapters/xt/profile-capture-contract'
import {
  OKX_FUTURES_PROFILE_CAPTURE,
  OKX_SPOT_PROFILE_CAPTURE,
} from '../adapters/okx/profile-capture-contract'

export const PROFILE_CAPTURE_CONTRACT_DOCUMENT = 'arena.profile-capture-contract@1' as const

/** The #489 score-input metric vocabulary (arena.profile_attestable_metrics()). */
export const PROFILE_ATTESTABLE_METRICS = [
  'roi',
  'pnl',
  'win_rate',
  'mdd',
  'sharpe',
  'copier_count',
  'total_positions',
  'sortino',
  'calmar',
  'volatility',
] as const
export type ProfileAttestableMetric = (typeof PROFILE_ATTESTABLE_METRICS)[number]

/**
 * How the RAW field value maps onto the parsed (stored) value:
 * - identity: stored = raw
 * - fraction_to_percent: stored = raw * 100 (upstream 0.123 → 12.3 %)
 * - abs / abs_fraction_to_percent: drawdowns some sources sign negatively
 * - decimal_e2 / decimal_e4 / decimal_e8: fixed-point integers scaled by
 *   10^n; stored = raw / 10^n (Bybit `…E4` percents are E2 of a percent:
 *   1771 → 17.71 %; `…SharpeRatioE4` -24707 → -2.4707; `…E8` money text
 *   "-21472556189" → -214.72556189)
 */
export type ProfileMetricTransform =
  | 'identity'
  | 'fraction_to_percent'
  | 'abs'
  | 'abs_fraction_to_percent'
  | 'decimal_e2'
  | 'decimal_e4'
  | 'decimal_e8'

/**
 * One step of a metric's payload path. A string is an object key, a number an
 * array index. `byTimeframe` names the key per contracted timeframe, for
 * sources whose one response carries every window under timeframe-prefixed
 * keys (Bybit leader-income: sevenDayProfitE8 / thirtyDayProfitE8 / ...).
 * `last` is the final element of a non-empty array, for sources whose window
 * value is the end point of a per-window daily series whose length depends on
 * the trader (BTCC profit: the window's cumulative ROI is the last day's
 * dayTotalProfitRate). `matchTimeframe` is the one element of an array whose
 * named key holds the contracted timeframe as a number, for sources whose one
 * response lists every window as an array element tagged with its window
 * (Bitget bots tradeStrategyInfo: performances[] with performanceType 7 / 30
 * / 90, #956). No element or more than one is a path that does not exist.
 * The manifest records the resolved, concrete path (the array index the value
 * was read at).
 */
export type ProfilePathSegment =
  | string
  | number
  | ProfileLastElementSegment
  | ProfileMatchTimeframeSegment
  | { readonly byTimeframe: Readonly<Partial<Record<'7' | '30' | '90', string>>> }

/**
 * The array element whose `matchTimeframe` key equals the timeframe (see
 * ProfilePathSegment).
 */
export interface ProfileMatchTimeframeSegment {
  readonly matchTimeframe: string
}

/** A `matchTimeframe` step resolved for one timeframe (capture.ts finds the index). */
export interface ResolvedProfileMatchSegment {
  readonly match: { readonly key: string; readonly value: RankingTimeframe }
}

/** The final element of the array at this step (see ProfilePathSegment). */
export interface ProfileLastElementSegment {
  readonly last: true
}

/**
 * A metric path for one timeframe: concrete keys and indexes, plus `last`
 * steps that only the payload can resolve (capture.ts records the index).
 */
export type ResolvedProfileMetricPath = Array<
  string | number | ProfileLastElementSegment | ResolvedProfileMatchSegment
>

export function isProfileMatchTimeframeSegment(
  segment: unknown
): segment is ProfileMatchTimeframeSegment {
  return (
    segment !== null &&
    typeof segment === 'object' &&
    !Array.isArray(segment) &&
    Object.prototype.hasOwnProperty.call(segment, 'matchTimeframe')
  )
}

export function isResolvedProfileMatchSegment(
  segment: unknown
): segment is ResolvedProfileMatchSegment {
  return (
    segment !== null &&
    typeof segment === 'object' &&
    !Array.isArray(segment) &&
    Object.prototype.hasOwnProperty.call(segment, 'match')
  )
}

export function isProfileLastElementSegment(
  segment: unknown
): segment is ProfileLastElementSegment {
  return (
    segment !== null &&
    typeof segment === 'object' &&
    !Array.isArray(segment) &&
    Object.prototype.hasOwnProperty.call(segment, 'last')
  )
}

export interface ProfileEndpointContract {
  /** Stable id used by metric declarations and recorded in the manifest. */
  readonly id: string
  /** Public, credential-free origin, e.g. 'https://www.example.com'. */
  readonly origin: string
  /**
   * Exact pathname. For sources whose profile URL carries the trader in the
   * path it holds `{trader}` exactly once, as a whole segment; the capture
   * matches the attempt's own trader id there and the request projection
   * records the concrete pathname.
   */
  readonly pathname: string
  /**
   * Query parameters that belong to the request projection (identity of the
   * request: trader id, timeframe, ...). Every other parameter (cache busters,
   * signatures) is excluded from the projection hash.
   */
  readonly queryAllowlist: readonly string[]
  /** A complete capture must contain one page of every required endpoint. */
  readonly required: boolean
}

export interface ProfileMetricFieldContract {
  readonly endpoint: string
  /** Path inside that endpoint's JSON payload; numbers index arrays. */
  readonly path: readonly ProfilePathSegment[]
  readonly transform: ProfileMetricTransform
}

/**
 * A metric Arena computes from the capture's RAW payload (owner decision
 * 2026-12-05, #708: a pure DEX whose upstream publishes no such value, e.g.
 * gTrade ROI). `derivation` names a registered, versioned pure function
 * (`<id>@<n>`, see PROFILE_METRIC_DERIVATIONS): the capture re-runs it over
 * the endpoint's payload and attests the metric only when the parser's value
 * equals its result. The name is part of the contract document, so changing
 * the algorithm means a new version, a new contract hash and a new
 * registration. Such a value is `derived`, never exchange-provided.
 */
export interface ProfileMetricDerivationContract {
  readonly endpoint: string
  readonly derivation: string
}

export type ProfileMetricContract = ProfileMetricFieldContract | ProfileMetricDerivationContract

export function isProfileMetricDerivation(
  metric: ProfileMetricContract
): metric is ProfileMetricDerivationContract {
  return Object.prototype.hasOwnProperty.call(metric, 'derivation')
}

/**
 * A registered derivation: the window's value from one endpoint payload, or
 * null when the payload does not determine it (honest absence). Must be pure:
 * no clock, no I/O, the same payload and timeframe always give the same value.
 */
export type ProfileMetricDerivation = (
  payload: unknown,
  timeframe: RankingTimeframe
) => number | null

const DERIVATION_NAME = /^[a-z][a-z0-9_-]{0,62}@[1-9][0-9]*$/

/**
 * Registered derivations by `<id>@<n>`. Adding one is a reviewed change; a
 * registered function is never edited in place (its golden test pins the
 * outputs) — a new algorithm is a new version.
 */
export const PROFILE_METRIC_DERIVATIONS: ReadonlyMap<string, ProfileMetricDerivation> = new Map([
  [GTRADE_ROI_DERIVATION, gtradePeakOpenCollateralRoiV1],
])

/** Placeholder a templated endpoint pathname uses for the trader id. */
export const PROFILE_ENDPOINT_TRADER_PLACEHOLDER = '{trader}'

/**
 * The concrete pathname of an endpoint for one trader. A pathname without the
 * placeholder is returned as is.
 */
export function profileEndpointPathname(
  endpoint: ProfileEndpointContract,
  exchangeTraderId: string
): string {
  return endpoint.pathname.split(PROFILE_ENDPOINT_TRADER_PLACEHOLDER).join(exchangeTraderId)
}

export interface ProfileCaptureContract {
  readonly document: typeof PROFILE_CAPTURE_CONTRACT_DOCUMENT
  /**
   * `<source_slug>-profile-capture@<version>`; bump the version on any change.
   * A source whose accounts come in kinds read through different endpoints
   * (bitget_futures: type 1 trace family, type 2 UTA portfolio) declares one
   * contract per kind; an additional kind's contract is named
   * `<source_slug>_<kind>-profile-capture@<version>` and the adapter picks the
   * contract per trader (SourceAdapter.profileCaptureContractFor).
   */
  readonly captureContract: string
  readonly sourceSlug: string
  readonly timeframes: readonly RankingTimeframe[]
  readonly endpoints: readonly ProfileEndpointContract[]
  readonly metrics: Readonly<Partial<Record<ProfileAttestableMetric, ProfileMetricContract>>>
}

const CONTRACT_NAME = /^([a-z0-9_]+)-profile-capture@[1-9][0-9]*$/
const CONTRACT_KIND = /^[a-z0-9]+$/

/** The name's prefix is the source slug, or the slug + `_<kind>`. */
function contractNameNamesSource(prefix: string, sourceSlug: string): boolean {
  if (prefix === sourceSlug) return true
  return (
    prefix.startsWith(`${sourceSlug}_`) && CONTRACT_KIND.test(prefix.slice(sourceSlug.length + 1))
  )
}
const ENDPOINT_ID = /^[a-z][a-z0-9_]{0,63}$/

function fail(contract: { captureContract?: unknown }, reason: string): never {
  throw new TypeError(`[profile-capture] ${String(contract.captureContract)}: ${reason}`)
}

/** Structural validation; throws on the first violation. */
export function assertProfileCaptureContract(
  contract: ProfileCaptureContract,
  derivations: ReadonlyMap<string, ProfileMetricDerivation> = PROFILE_METRIC_DERIVATIONS
): void {
  if (contract.document !== PROFILE_CAPTURE_CONTRACT_DOCUMENT) fail(contract, 'unknown document')
  const name = CONTRACT_NAME.exec(contract.captureContract)
  if (!name) fail(contract, 'contract name must be <source_slug>-profile-capture@<n>')
  if (!contractNameNamesSource(name[1], contract.sourceSlug)) {
    fail(contract, 'contract name must start with its source')
  }
  if (
    contract.timeframes.length === 0 ||
    new Set(contract.timeframes).size !== contract.timeframes.length ||
    contract.timeframes.some((tf) => tf !== 7 && tf !== 30 && tf !== 90)
  ) {
    fail(contract, 'timeframes must be distinct values of 7/30/90')
  }
  if (contract.endpoints.length === 0) fail(contract, 'at least one endpoint is required')
  const endpointIds = new Set<string>()
  const routes = new Set<string>()
  for (const endpoint of contract.endpoints) {
    if (!ENDPOINT_ID.test(endpoint.id) || endpointIds.has(endpoint.id)) {
      fail(contract, `endpoint id ${endpoint.id} is malformed or duplicated`)
    }
    endpointIds.add(endpoint.id)
    let origin: URL
    try {
      origin = new URL(endpoint.origin)
    } catch {
      fail(contract, `endpoint ${endpoint.id} origin is not a URL`)
    }
    if (origin.protocol !== 'https:' || origin.origin !== endpoint.origin) {
      fail(contract, `endpoint ${endpoint.id} origin must be a bare https origin`)
    }
    if (!endpoint.pathname.startsWith('/')) fail(contract, `endpoint ${endpoint.id} pathname`)
    const placeholders = endpoint.pathname.split(PROFILE_ENDPOINT_TRADER_PLACEHOLDER).length - 1
    if (
      placeholders > 1 ||
      (placeholders === 1 &&
        !endpoint.pathname.split('/').includes(PROFILE_ENDPOINT_TRADER_PLACEHOLDER)) ||
      /[{}]/.test(endpoint.pathname.split(PROFILE_ENDPOINT_TRADER_PLACEHOLDER).join(''))
    ) {
      fail(contract, `endpoint ${endpoint.id} pathname placeholder is malformed`)
    }
    const route = `${endpoint.origin}${endpoint.pathname}`
    if (routes.has(route)) fail(contract, `endpoint ${endpoint.id} route is duplicated`)
    routes.add(route)
  }
  if (!contract.endpoints.some((endpoint) => endpoint.required)) {
    fail(contract, 'at least one endpoint must be required')
  }
  const declared = Object.entries(contract.metrics) as Array<
    [string, ProfileMetricContract | undefined]
  >
  if (declared.length === 0) fail(contract, 'at least one metric is required')
  for (const [metric, field] of declared) {
    if (!(PROFILE_ATTESTABLE_METRICS as readonly string[]).includes(metric) || !field) {
      fail(contract, `metric ${metric} is not attestable`)
    }
    const endpoint = contract.endpoints.find((candidate) => candidate.id === field.endpoint)
    if (!endpoint) fail(contract, `metric ${metric} names an undeclared endpoint`)
    // A metric from an optional endpoint would make attestation depend on
    // whether that page happened to be fetched; keep evidence deterministic.
    if (!endpoint.required) fail(contract, `metric ${metric} must come from a required endpoint`)
    if (isProfileMetricDerivation(field)) {
      if (Object.keys(field).sort().join(',') !== 'derivation,endpoint') {
        fail(contract, `metric ${metric} mixes a derivation with a field path`)
      }
      if (typeof field.derivation !== 'string' || !DERIVATION_NAME.test(field.derivation)) {
        fail(contract, `metric ${metric} derivation name must be <id>@<n>`)
      }
      if (!derivations.has(field.derivation)) {
        fail(contract, `metric ${metric} derivation ${field.derivation} is not registered`)
      }
      continue
    }
    if (field.path.length === 0) fail(contract, `metric ${metric} path is empty`)
    for (const timeframe of contract.timeframes) {
      if (resolveProfileMetricPath(field.path, timeframe) === null) {
        fail(contract, `metric ${metric} path has no key for ${timeframe}d`)
      }
    }
  }
}

/**
 * The path of a metric for one timeframe, or null when a `byTimeframe` step
 * names no (or an empty) key for it or a `last` / `matchTimeframe` step is
 * malformed. `last` and `matchTimeframe` steps stay symbolic; the capture
 * resolves them against the payload.
 */
export function resolveProfileMetricPath(
  path: readonly ProfilePathSegment[],
  timeframe: RankingTimeframe
): ResolvedProfileMetricPath | null {
  const resolved: ResolvedProfileMetricPath = []
  for (const segment of path) {
    if (typeof segment === 'string' || typeof segment === 'number') {
      resolved.push(segment)
      continue
    }
    if (isProfileLastElementSegment(segment)) {
      // Exactly { last: true }: anything else is a malformed step.
      if (Object.keys(segment).length !== 1 || segment.last !== true) return null
      resolved.push({ last: true })
      continue
    }
    if (isProfileMatchTimeframeSegment(segment)) {
      // Exactly { matchTimeframe: '<key>' }: anything else is a malformed step.
      const key = segment.matchTimeframe
      if (Object.keys(segment).length !== 1 || typeof key !== 'string' || key.length === 0) {
        return null
      }
      resolved.push({ match: { key, value: timeframe } })
      continue
    }
    const keys = Object.keys(segment.byTimeframe)
    const key = segment.byTimeframe[String(timeframe) as '7' | '30' | '90']
    if (
      keys.some((tf) => tf !== '7' && tf !== '30' && tf !== '90') ||
      typeof key !== 'string' ||
      key.length === 0
    ) {
      return null
    }
    resolved.push(key)
  }
  return resolved
}

/** The sha256 the registration migration inserts as contract_sha256. */
export function profileCaptureContractSha256(
  contract: ProfileCaptureContract,
  derivations: ReadonlyMap<string, ProfileMetricDerivation> = PROFILE_METRIC_DERIVATIONS
): string {
  assertProfileCaptureContract(contract, derivations)
  return strictCanonicalSha256(contract)
}

/** Metrics a contract attests, in the database's sorted order. */
export function profileContractMetrics(
  contract: ProfileCaptureContract
): ProfileAttestableMetric[] {
  return (Object.keys(contract.metrics) as ProfileAttestableMetric[]).sort()
}

/** Where a metric lives in ParsedStats (and so in arena.trader_stats). */
export function parsedStatsMetricValue(
  stats: ParsedStats,
  metric: ProfileAttestableMetric
): unknown {
  switch (metric) {
    case 'roi':
      return stats.roi
    case 'pnl':
      return stats.pnl
    case 'win_rate':
      return stats.winRate
    case 'mdd':
      return stats.mdd
    case 'sharpe':
      return stats.sharpe
    case 'copier_count':
      return stats.copierCount
    case 'total_positions':
      return stats.totalPositions
    case 'sortino':
    case 'calmar':
    case 'volatility':
      return stats.extras[metric]
  }
}

/**
 * Declared contracts, keyed by source slug: the source's primary contract,
 * the one Tier-B uses for a trader unless the adapter names another
 * (profileCaptureContractFor) and the one derive-boards and the ROI basis
 * read. Declaring a source is a reviewed change that adds its contract here
 * AND a migration that registers profileCaptureContractSha256(contract) for
 * it (see docs/PROFILE_CAPTURE_EVIDENCE.md); until that row exists, start
 * refuses the attempt and the source publishes unattested exactly as before.
 */
export const PROFILE_CAPTURE_CONTRACTS: ReadonlyMap<string, ProfileCaptureContract> = new Map(
  [
    BINANCE_FUTURES_PROFILE_CAPTURE,
    BINANCE_SPOT_PROFILE_CAPTURE,
    BYBIT_COPYTRADE_PROFILE_CAPTURE,
    BLOFIN_FUTURES_PROFILE_CAPTURE,
    BLOFIN_SPOT_PROFILE_CAPTURE,
    BTCC_FUTURES_PROFILE_CAPTURE,
    OKX_FUTURES_PROFILE_CAPTURE,
    OKX_SPOT_PROFILE_CAPTURE,
    TOOBIT_FUTURES_PROFILE_CAPTURE,
    BITGET_CFD_PROFILE_CAPTURE,
    BITGET_FUTURES_PROFILE_CAPTURE,
    BITGET_BOTS_FUTURES_PROFILE_CAPTURE,
    BITGET_BOTS_SPOT_PROFILE_CAPTURE,
    MEXC_FUTURES_PROFILE_CAPTURE,
    GATE_FUTURES_PROFILE_CAPTURE,
    GTRADE_PROFILE_CAPTURE,
    XT_FUTURES_PROFILE_CAPTURE,
    PHEMEX_FUTURES_PROFILE_CAPTURE,
  ].map((contract) => [contract.sourceSlug, contract])
)

/**
 * Additional per-kind contracts (see ProfileCaptureContract.captureContract):
 * reachable only by name, for a trader the adapter routes to them. Each is
 * registered by its own migration next to the source's primary row
 * (arena.profile_capture_contracts is keyed by source and contract name).
 */
export const ADDITIONAL_PROFILE_CAPTURE_CONTRACTS: readonly ProfileCaptureContract[] = [
  BITGET_FUTURES_UTA_PROFILE_CAPTURE,
]

/** Every declared contract (primary and additional), keyed by contract name. */
export const PROFILE_CAPTURE_CONTRACTS_BY_NAME: ReadonlyMap<string, ProfileCaptureContract> =
  contractsByName([...PROFILE_CAPTURE_CONTRACTS.values(), ...ADDITIONAL_PROFILE_CAPTURE_CONTRACTS])

function contractsByName(
  contracts: readonly ProfileCaptureContract[]
): ReadonlyMap<string, ProfileCaptureContract> {
  const byName = new Map<string, ProfileCaptureContract>()
  for (const contract of contracts) {
    if (byName.has(contract.captureContract)) {
      throw new TypeError(`[profile-capture] ${contract.captureContract} is declared twice`)
    }
    byName.set(contract.captureContract, contract)
  }
  return byName
}

/**
 * The declared contract `captureContract` of `sourceSlug`. Throws when no
 * such contract is declared or it belongs to another source: an adapter that
 * names a contract the registry does not hold is a code defect, not a trader
 * to publish unattested.
 */
export function getProfileCaptureContractByName(
  sourceSlug: string,
  captureContract: string,
  registry: ReadonlyMap<string, ProfileCaptureContract> = PROFILE_CAPTURE_CONTRACTS_BY_NAME
): ProfileCaptureContract {
  const contract = registry.get(captureContract) ?? null
  if (contract === null) {
    throw new TypeError(`[profile-capture] ${captureContract} is not a declared contract`)
  }
  assertProfileCaptureContract(contract)
  if (contract.sourceSlug !== sourceSlug || contract.captureContract !== captureContract) {
    throw new TypeError(
      `[profile-capture] ${captureContract} is not a contract of source ${sourceSlug}`
    )
  }
  return contract
}

export function getProfileCaptureContract(
  sourceSlug: string,
  registry: ReadonlyMap<string, ProfileCaptureContract> = PROFILE_CAPTURE_CONTRACTS
): ProfileCaptureContract | null {
  const contract = registry.get(sourceSlug) ?? null
  if (contract) {
    assertProfileCaptureContract(contract)
    if (contract.sourceSlug !== sourceSlug) {
      throw new TypeError(`[profile-capture] registry key ${sourceSlug} holds another source`)
    }
  }
  return contract
}
