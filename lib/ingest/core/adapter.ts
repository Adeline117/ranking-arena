/**
 * SourceAdapter — the single interface every source implements (spec §2.1).
 *
 * One adapter may serve several arena.sources rows (e.g. the `bitget`
 * adapter serves bitget_futures/spot/cfd via src.meta.boardKey). Adapters
 * contain ALL site-specific quirks; nothing site-specific leaks into the
 * framework.
 *
 * Fetch methods receive a FetchSession (Playwright/HTTP, rate-budgeted,
 * UTC-pinned) and return RAW payloads. Parse methods are PURE functions of
 * (raw, ctx) so any stored RAW object can be re-parsed (spec §5.5) — they
 * must never touch the network, the clock, or module state.
 */

import type {
  BoardSeriesBlock,
  ExpectedMetrics,
  HistoryKind,
  ParseCtx,
  ParsedHistoryRow,
  ParsedLeaderboardPage,
  ParsedLeaderboardRow,
  ParsedPosition,
  ParsedProfile,
  RankingTimeframe,
  RawBundle,
  RawPage,
  SourceRow,
  SurfaceCapabilities,
  Timeframe,
} from './types'
import type { FetchSession } from '../fetch/types'
import type { AnyLeaderboardCapture } from '../fetch/capture'
import type { AttemptBoundLeaderboardAcquisitionContract } from '../acquisition-attempts'
import type { ProfileQualityReject } from './profile-quality'
import type { LeaderboardIdentityMergeAnnotation } from '../staging/validate'
import type { SelectedHistoryTerminalVerifier } from '../history-acquisition'
import type {
  ContinuableHistoryKind,
  HistoryContinuationCapability,
  HistoryFetchOptions,
} from './history-continuation'

/** Lets expensive adapters defer deep enrichment off interactive/series paths. */
export type ProfileFetchIntent = 'scheduled_full' | 'series_only' | 'interactive_deferred'

export interface ProfileFetchOptions {
  intent: ProfileFetchIntent
  /**
   * The trader's row (arena.leaderboard_entries.raw) on the latest passed
   * native board of the requested timeframe, when the caller has one (Tier-B).
   * An adapter whose board ranks one of several accounts per trader per
   * window (bitget_cfd, identity_merge) routes by it, so the profile is the
   * account ranked in that window and not traders.meta's single routing id.
   */
  boardRow?: Record<string, unknown> | null
}

export interface LeaderboardValidationOptions {
  purpose: 'publication' | 'evidence_only'
}

export interface SourceAdapter {
  /** Matches arena.sources.adapter_slug. */
  readonly slug: string
  readonly capabilities: SurfaceCapabilities
  /**
   * Optional source-row refinement for adapters shared by more than one
   * product. The static capability remains the adapter-wide upper bound;
   * returning false here declares that a specific source cannot expose the
   * surface (for example, OKX's public position APIs are SWAP-only even
   * though the same adapter also serves its SPOT leaderboard).
   */
  supportsSurface?(src: SourceRow, surface: keyof SurfaceCapabilities): boolean
  /**
   * Optional per-trader choice of the profile capture contract (#1408, #1584).
   * A contract declares one set of required endpoints; a source whose
   * accounts are read through different endpoint families declares one
   * contract per family (lib/ingest/profile-capture/contract.ts), and the
   * adapter returns the name of the contract this trader's profile request
   * follows, routed by the window's board row like getProfile. null = no
   * contract covers this trader: Tier-B opens no attempt and the profile is
   * published without evidence, exactly as before a contract existed, instead
   * of recording an attempt that can only end processing_failed. Absent = the
   * source's primary contract applies to every trader.
   */
  profileCaptureContractFor?(
    src: SourceRow,
    traderMeta: Record<string, unknown> | null | undefined,
    boardRow: Record<string, unknown> | null | undefined
  ): string | null
  /** Declarative "should-have" metric contract (see ExpectedMetrics in
   *  types.ts): metrics the exchange provides and our parsers must emit.
   *  Locked by the expected-metrics-parity test + the fill-rate sentinel.
   *  Optional during rollout — the parity test flags undeclared adapters. */
  readonly expectedMetrics?: ExpectedMetrics

  /**
   * Exact attempt-bound evidence contract requested before any upstream I/O.
   * Existing capture adapters default to V3; partitioned adapters must name
   * V4 explicitly so registry lookup can never substitute another contract.
   */
  readonly leaderboardAcquisitionContract?: AttemptBoundLeaderboardAcquisitionContract
  /**
   * Per-source override of `leaderboardAcquisitionContract`, for an adapter
   * that serves boards of both kinds (bitget: bitget_futures is read in two
   * signed_boundary segments, V4; bitget_spot / bitget_cfd are V3).
   */
  leaderboardAcquisitionContractFor?(src: SourceRow): AttemptBoundLeaderboardAcquisitionContract
  /** Authoritative ordered partition ids for an explicitly partitioned capture. */
  leaderboardPartitionIds?(src: SourceRow, timeframe: RankingTimeframe): readonly string[]

  /** Tier A: stream leaderboard pages for one timeframe. */
  listLeaderboard(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe
  ): AsyncIterable<RawPage>

  /**
   * Evidence-preserving Tier-A capture used during the trust-gate rollout.
   * Processors must prefer this over `listLeaderboard` when present; absence
   * means acquisition/population trust is unavailable, never implicitly
   * verified. The legacy stream remains until every source is migrated.
   */
  captureLeaderboard?(
    session: FetchSession,
    src: SourceRow,
    timeframe: RankingTimeframe,
    options?: { signal?: AbortSignal }
  ): Promise<AnyLeaderboardCapture>

  /** Tier B/C: the main profile surface (stats blocks + charts) for one TF.
   *  Must be a small number of replayed JSON requests (spec §2.4: 1-3s).
   *  `traderMeta` = arena.traders.meta — adapters that route profile calls
   *  by an id other than exchange_trader_id (e.g. Bitget UTA portfolio_id)
   *  read it from here; omitting it degrades gracefully. */
  getProfile(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    timeframe: Timeframe,
    traderMeta: Record<string, unknown> | null | undefined,
    options: ProfileFetchOptions
  ): Promise<RawBundle>

  /** Tier D: current open positions (snapshot semantics). */
  getPositions(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    traderMeta?: Record<string, unknown> | null
  ): Promise<RawBundle>

  /** Append-only histories: yield newest→older pages; the caller stops
   *  consuming once rows overlap the stored cursor (spec §2.3).
   *  `options.continuation` (issue #440) asks for a bounded backward run that
   *  starts below a page-cap truncation instead of at the newest page; only
   *  adapters whose `historyContinuation` reports support receive it. */
  getHistory(
    session: FetchSession,
    src: SourceRow,
    exchangeTraderId: string,
    kind: HistoryKind,
    cursor: string | null,
    traderMeta?: Record<string, unknown> | null,
    options?: HistoryFetchOptions
  ): AsyncIterable<RawPage>

  /**
   * Whether a page-cap-truncated orders/transfers stream can be continued
   * backward on later runs, and how. Absent = not wired (recorded explicitly
   * as unsupported on the truncation marker, never silently assumed).
   */
  historyContinuation?(src: SourceRow, kind: ContinuableHistoryKind): HistoryContinuationCapability

  /**
   * Reviewed, versioned verifier selected for one concrete history surface.
   * A terminal claim remains unknown when this is absent; returning a claim
   * alone can never authorize completeness.
   */
  historyTerminalVerifier?(
    src: SourceRow,
    kind: HistoryKind
  ): SelectedHistoryTerminalVerifier | null

  // ── Pure parsers ──
  parseLeaderboard(raw: unknown, ctx: ParseCtx): ParsedLeaderboardPage
  /** Optional source-specific whole-board quality gate. Processors invoke it
   * after generic staging validation and before manifest/publication work. */
  validateLeaderboard?(
    result: Readonly<{
      parsedRows: readonly ParsedLeaderboardRow[]
      validRows: readonly ParsedLeaderboardRow[]
      rejectedRowCount: number
    }>,
    src: SourceRow,
    timeframe: RankingTimeframe,
    options?: LeaderboardValidationOptions
  ): void
  /**
   * Optional: for a source that ranks one row per identity (its exhaustion
   * declaration has identity_merge), the annotation the staging dedupe
   * applies to every kept row (validateLeaderboardRows). Null or absent: rows
   * are kept unannotated.
   */
  leaderboardIdentityMerge?(src: SourceRow): LeaderboardIdentityMergeAnnotation | null
  parseProfile(raw: unknown, ctx: ParseCtx): ParsedProfile
  /** Optional source-specific whole-profile quality gate. Processors invoke
   *  it only after RAW is durable and before any serving/cache publication. */
  validateProfile?(
    profile: ParsedProfile,
    ctx: ParseCtx,
    requestedTimeframe: Timeframe,
    raw: unknown
  ): ProfileQualityReject[]

  /**
   * OPTIONAL board-level series (spec §13.1 "free series"). Some boards embed
   * a per-trader cumulative ROI/PnL sparkline IN the leaderboard row (okx
   * pnlRatios, toobit leaderTradeProfit, xt chart, blofin chart_data.roi,
   * bitunix dailyWinRate/dailyPl, binance_web3 dailyPNL). Decoding it costs
   * ZERO extra fetches —
   * the array already rides in row.raw from the Tier-A crawl. When present,
   * EVERY ranked trader (not just topN) gets a chart for free, closing the
   * long-tail coverage gap that otherwise waits on Tier-B/C profile fetches.
   *
   * Returns exchangeTraderId → series blocks for the given board TF. Adapters
   * whose board has no inline series simply omit this method. PURE — same
   * (raw, ctx) re-parse contract as the other parsers.
   */
  parseLeaderboardSeries?(
    raw: unknown,
    ctx: ParseCtx,
    timeframe: RankingTimeframe
  ): Map<string, BoardSeriesBlock[]>
  parsePositions(raw: unknown, ctx: ParseCtx): ParsedPosition[]
  parseHistory(raw: unknown, kind: HistoryKind, ctx: ParseCtx): ParsedHistoryRow[]
}

// ── Registry ──

const registry = new Map<string, SourceAdapter>()

export function registerAdapter(adapter: SourceAdapter): void {
  if (registry.has(adapter.slug)) {
    throw new Error(`[ingest] adapter already registered: ${adapter.slug}`)
  }
  registry.set(adapter.slug, adapter)
}

export function getAdapter(slug: string): SourceAdapter {
  const adapter = registry.get(slug)
  if (!adapter) {
    throw new Error(
      `[ingest] no adapter registered for slug "${slug}" — ` +
        `did you import its module in the worker bootstrap?`
    )
  }
  return adapter
}

export function listAdapters(): string[] {
  return [...registry.keys()]
}
