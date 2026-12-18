/**
 * Frontend contracts for the new serving layer (ARENA_DATA_SPEC v1.2 §2.4/§6).
 *
 * Components consume ONLY these shapes — whether the data came from the new
 * arena.* schema or the legacy tables is decided by the per-source cutover
 * flag and hidden behind the fetchers/legacy adapter. Money is never a bare
 * number (spec §5.8): summing across currencies must be a type-level error.
 */

export type ServingTimeframe = 7 | 30 | 90 | 'inception'
export type TfAvailability = 'native' | 'derived' | 'absent'
export type ServingCurrency = 'USDT' | 'USDx' | 'USDC' | 'USD'

export interface Provenance {
  /** Exchange/source slug, e.g. 'bitget_futures'. */
  source: string
  /** ISO UTC timestamp — snapshot scraped_at or stats as_of. Render-side
   *  converts to viewer-local time (spec §5.9). */
  asOf: string
  /** Derived board / derived timeframe (MEXC/BTCC, computed 90d). */
  derived?: boolean
  /**
   * #1460: capture time of the OLDEST published value on a native period's
   * row (public data_as_of). `asOf` stays the board's time; this only lets the
   * page say that some metrics were captured earlier.
   */
  oldestValueAsOf?: string
}

/**
 * Record surfaces carry three distinct clocks. None may substitute for
 * another: sourceAsOf is upstream-disclosed freshness, observedAt is when
 * Arena captured the response, and publishedAt is the serving commit time.
 */
export interface RecordProvenance {
  source: string
  sourceAsOf: string | null
  observedAt: string | null
  publishedAt: string | null
}

export interface Money {
  value: number
  currency: ServingCurrency
}

/** Tier-A guarantee: renders with ZERO on-demand fetching (spec §2.4-1). */
export interface TraderFirstScreen {
  source: string
  exchangeTraderId: string
  nickname: string | null
  avatarMirrorUrl: string | null
  avatarOriginUrl: string | null
  /** Final renderable src (spec §1.4): mirror direct → proxied origin → null
   *  (null = caller renders gradient + initial fallback). */
  avatarSrc: string | null
  walletAddress: string | null
  traderKind: 'human' | 'bot'
  botStrategy: 'martingale' | 'grid' | 'ai' | null
  /** Set only on a synthesized first screen whose read errored or timed out. */
  readFailed?: true
  /**
   * Bitget/HTX only (#1621): the exchange's style labels from the trader's
   * fresh 90D profile stats row (lib/data/serving/profile-style-labels.ts).
   * Absent when there are none. Other sources carry theirs on the board row,
   * in entries[].extras.exchange_style_labels.
   */
  profileStyleLabels?: string[]
  entries: Array<{
    timeframe: 7 | 30 | 90
    /**
     * A published rank only. The arena first-screen RPC may retain a raw board
     * observation for identity/extras, but public consumers must never receive
     * that observation as a rank unless the current sealed ranking cohort
     * independently proves it.
     */
    rank: number | null
    /** Rank board of `rank` (#728); null = publication not split. */
    rankBoard?: string | null
    /** Per-timeframe authority state for the rank/ROI/PnL projection. */
    rankingVisibility: 'verified' | 'partial' | 'unknown'
    rankingVisibilityReason: string | null
    headlineRoi: number | null
    /**
     * The published ranking view has no settlement-currency column. Do not
     * attach a raw board currency to its numeric PnL; it remains null until a
     * currency-attested public projection exists.
     */
    headlinePnl: Money | null
    headlineWinRate: number | null
    /**
     * Arena follower count from the published ranking row (the scorer's
     * count_trader_account_followers), only for a verified timeframe.
     */
    arenaFollowers?: number | null
    /** Board-card extras (lib/data/serving/board-extras.ts). `win_rate` / `mdd`
     *  here are the PUBLISHED ranking values in percent (or absent) — the
     *  exchange's raw values are replaced in overlayPublicFirstScreenRanking. */
    extras: Record<string, unknown>
    provenance: Provenance
  }>
}

/** /api/traders/[handle]/first-screen payload — used by the client-side
 *  ?platform= account disambiguation (the trader page is ISR-static, so the
 *  server component cannot read searchParams and resolves without a platform
 *  hint; the client validates + re-fetches the requested account here). */
export interface TraderFirstScreenResponse {
  /** Exact decoded selector that reached this transport boundary. */
  request: { platform: string; handle: string }
  /** Canonical serving identity resolved from the requested selector. */
  subject: { platform: string; traderKey: string }
  firstScreen: TraderFirstScreen
  capability: SourceCapability | null
  /** Active read-only API authorization: account data is first-party verified. */
  is_verified_data: boolean
}

export type CoreCacheState = 'warm' | 'cold-fetched' | 'pending' | 'quarantined'

/** One on-demand request per timeframe (spec §2.4-2). */
export interface TraderCoreModules {
  timeframe: ServingTimeframe
  /** Superset metric block; NULL = source doesn't expose it (NULL-collapse). */
  stats: Record<string, number | string | null>
  currency: ServingCurrency
  series: Record<string, Array<{ ts: string; value: number }>>
  extras: Record<string, unknown>
  provenance: Provenance
  cacheState: CoreCacheState
}

/** /core route payload: full modules, a pending shell, or the temporary
 * structural-empty public projection while historical core evidence is absent. */
export type TraderCoreResponse =
  | TraderCoreModules
  | { timeframe: ServingTimeframe; cacheState: 'pending' }

export type RecordKind = 'positions' | 'position_history' | 'orders' | 'transfers' | 'copiers'

/**
 * Trust state for append-only record history. `complete` is deliberately
 * narrow: callers may only emit it after binding terminal acquisition evidence
 * to the served page or aggregate. Preview/on-demand reads stay `partial`;
 * legacy warm reads whose evidence is not yet joined stay `unknown`.
 */
export type HistoryCompletenessState = 'complete' | 'partial' | 'unknown'

export type HistoryCompletenessReason =
  | 'verified_terminal_history'
  | 'interactive_preview'
  | 'history_evidence_not_bound'

export type HistoryEvidenceState =
  | 'verified'
  | 'missing'
  | 'invalid'
  | 'verifier_missing'
  | 'rejected'
  | 'caller_limited'
  | 'upstream_error'

export type HistoryScanTerminalState = 'exhausted' | 'cursor_overlap' | 'partial' | 'unknown'

export type HistoryCompletenessBlockerReason =
  | 'terminal_claim_missing'
  | 'terminal_claim_invalid'
  | 'terminal_verifier_missing'
  | 'terminal_claim_rejected'
  | 'caller_limit'
  | 'upstream_error'

export interface HistoryCompleteness {
  state: HistoryCompletenessState
  reason: HistoryCompletenessReason
  evidenceState?: HistoryEvidenceState
  scanTerminalState?: HistoryScanTerminalState
  blockerReasons?: HistoryCompletenessBlockerReason[]
}

export interface RecordsPage<T = Record<string, unknown>> {
  rows: T[]
  nextCursor: string | null
  provenance: RecordProvenance
  cacheState: CoreCacheState
  /** Present for position_history/orders/transfers; omitted for current positions. */
  completeness?: HistoryCompleteness
  /**
   * Present only when the source answered that this trader does not make the
   * surface public (#843). Rows are then empty by design, not missing.
   */
  availability?: RecordAvailability
}

/** The source declined the surface as not public; stored rows are hidden (#843). */
export interface RecordAvailability {
  state: 'hidden'
  reason: 'not_public'
}

/** Copier data is AGGREGATE-ONLY — no row-level identifiers, ever (spec §6). */
export interface CopierAggregate {
  copierCount: number | null
  copierCountMax: number | null
  totalCopierPnl: Money | null
  pnlDistribution: Array<{ bucket: string; count: number }>
  depth: 'full' | 'top10' | 'top3_preview' | 'none'
  provenance: RecordProvenance
  /** Collection/history evidence, distinct from the source's advertised depth. */
  completeness?: HistoryCompleteness
}

/** Capability matrix — data, not code (spec §6): derived from the sources
 *  row + observed non-NULL coverage; adding an exchange never touches UI. */
export interface SourceCapability {
  timeframes: Record<'7' | '30' | '90', TfAvailability>
  inceptionTf: boolean
  /** Superset stat keys this source actually exposes. */
  metrics: string[]
  surfaces: Record<RecordKind, boolean>
  copierDepth: 'full' | 'top10' | 'top3_preview' | 'none'
  currency: ServingCurrency
  isOnchain: boolean
  derivedBoardNote: boolean
  exchangeName: string
  /**
   * The name public ranking rows carry for this source (#1291), e.g. 'btcc'
   * for the registry slug 'btcc_futures'. Null until migration 20261215125251
   * is applied; a reader must then not guess it from the slug.
   */
  publicSource?: string | null
}
