/**
 * Exhaustion completeness (`completeness_mode: 'exhausted'`).
 *
 * The reported-total mode proves a board complete when the accepted rows equal
 * an upstream-reported population. Many sources report no total and instead
 * signal the end of the board by exhaustion: a continuation flag, a reported
 * page count, or a short final page. This module is the second, equally strict
 * proof. A capture carries one `completeness` block; it holds only when every
 * condition below holds, and fails closed otherwise:
 *
 *  - the block binds every source page (ordinal, request hash, response hash,
 *    row count) of the manifest, contiguously from page one;
 *  - the declared end signal says "more" on every page but the last and "end"
 *    on the last (page_count: every page reports the same N and the capture
 *    stopped at page N; short_page: every page but the last is full;
 *    reported_total_pages: every page reports the same total T, the capture
 *    read N = ceil(T / page size) pages and page N + 1 was empty);
 *  - cross-page row identity: duplicates = observed - distinct keys, never
 *    above the declared allowance, and distinct keys = accepted population with
 *    zero rejected rows;
 *  - board stability: every page carries the same version token, or page one
 *    re-read after the last page yields identical row keys; or, for a live
 *    board that keeps moving while it is paged, bounded drift: the total each
 *    page reports, the distinct rows against the last reported total, and the
 *    duplicate rows each stay within the declared share of the board;
 *  - one ranked row per identity (`identity_merge`, bitget_cfd): the rows
 *    (portfolios) are each read exactly once and equal the last reported
 *    total, and the only rows dropped are those merged into the best-ranked
 *    row of the same identity. Declarations without it are judged as before.
 *
 * The declaration is the per-source capture contract. The database holds the
 * reviewed copy (arena.leaderboard_exhaustion_contracts) and re-checks the same
 * conditions (arena.leaderboard_exhaustion_completeness_holds) before an
 * outcome may be `complete` without a reported total, and again inside
 * public.rank_publication_trust_evidence.
 */

import { z } from 'zod'

import { strictCanonicalJson } from './strict-canonical-json'

export const LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT =
  'arena.ingest.leaderboard-exhaustion-completeness@1' as const

const SHA256 = /^[0-9a-f]{64}$/

/** A live-board contract may tolerate at most 1% of the board moving. */
export const MAX_REPORTED_TOTAL_DRIFT_BPS = 100

const sha256Schema = z
  .string()
  .regex(SHA256, 'must be a lowercase SHA-256 digest')
  .refine((value) => !/^0+$/.test(value), 'digest must not be all zeroes')
const safeNonNegativeIntegerSchema = z
  .number()
  .refine(
    (value) => Number.isSafeInteger(value) && !Object.is(value, -0) && value >= 0,
    'must be a non-negative safe integer'
  )
const safePositiveIntegerSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value >= 1, 'must be a positive safe integer')
const pathSegmentSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => value.trim() === value, 'path segments must be canonical')
const payloadPathSchema = z.array(pathSegmentSchema).min(1).max(8)
/**
 * The row array's path. Empty names the payload itself: a board answered as
 * a bare JSON array (gtrade /api/leaderboard/{window}). Every other path,
 * including the row key, still names at least one segment.
 */
const listPathSchema = z.array(pathSegmentSchema).max(8)
/** End-signal values are JSON scalars with an exact canonical form. */
const signalScalarSchema = z.union([
  z.string().max(256),
  z
    .number()
    .refine((value) => Number.isSafeInteger(value) && !Object.is(value, -0), 'integer only'),
  z.boolean(),
  z.null(),
])

export const leaderboardExhaustionEndSignalSchema = z.discriminatedUnion('kind', [
  /** A per-page continuation flag at `path` (e.g. data.nextFlag); `end_values` mean "no more". */
  z
    .object({
      kind: z.literal('flag'),
      path: payloadPathSchema,
      end_values: z.array(signalScalarSchema).min(1).max(8),
    })
    .strict(),
  /** A per-page reported page count at `path`; the board ends at that page. */
  z.object({ kind: z.literal('page_count'), path: payloadPathSchema }).strict(),
  /** The board ends at the first page with fewer rows than the configured page size. */
  z.object({ kind: z.literal('short_page') }).strict(),
  /**
   * A per-page reported row total at `path` that also counts rows the board
   * hides after pagination (bitmart_futures: total 98, 21 visible rows), so
   * neither the total nor a short page ends the board. The page count is
   * derived from it: N = ceil(total / page size). Pages 1..N all report the
   * same total (a page may hold fewer rows, or none), page N + 1 is read and
   * holds no row, and the rows read never exceed the total.
   */
  z.object({ kind: z.literal('reported_total_pages'), path: payloadPathSchema }).strict(),
  /**
   * A board read in two segments over one signed value column (bitget_futures,
   * #715): segment 1 sorted by the value descending, segment 2 ascending. The
   * proven population is the rows whose value is not zero: every row with a
   * positive value is in segment 1 before its first row with a value of zero
   * or below (the boundary), every row with a negative value in segment 2
   * before its first row of zero or above. Each segment ends on the page
   * holding its boundary; rows past a boundary are out of scope (excluded,
   * counted, never published). See signedBoundaryHolds.
   */
  z
    .object({
      kind: z.literal('signed_boundary'),
      /** Where, inside one row, the signed value is (a column of a row's column list). */
      value_column: z
        .object({
          /** The row's column list, e.g. itemVoList. */
          list_path: payloadPathSchema,
          /** Path, inside one column, of its code, and the code of the value column. */
          match_path: payloadPathSchema,
          match_value: z.string().min(1).max(128),
          /** Path, inside the matched column, of the value (a decimal string or number). */
          value_path: payloadPathSchema,
        })
        .strict(),
    })
    .strict(),
])

export const leaderboardExhaustionBoardVersionSchema = z.discriminatedUnion('kind', [
  /** Every page carries one board version token at `path` (e.g. okx dataVer). */
  z.object({ kind: z.literal('token'), path: payloadPathSchema }).strict(),
  /** No token: page one is re-read after the last page and must yield identical row keys. */
  z.object({ kind: z.literal('first_page_reread') }).strict(),
  /**
   * A live board: members and ranks change while it is paged, so no snapshot
   * can be frozen. Every page reports the board total at `path`; the proof
   * bounds how far the board moved during the capture instead of denying it.
   */
  z
    .object({
      kind: z.literal('reported_total_drift'),
      path: payloadPathSchema,
      /**
       * The allowance in basis points of the last reported total (100 = 1%,
       * the most a contract may declare). Relative, because a registered
       * declaration is immutable while the board keeps growing; the
       * declaration's max_duplicate_rows caps it in absolute rows.
       */
      max_drift_bps: z
        .number()
        .refine(
          (value) =>
            Number.isSafeInteger(value) &&
            !Object.is(value, -0) &&
            value >= 0 &&
            value <= MAX_REPORTED_TOTAL_DRIFT_BPS,
          'must be an integer between 0 and 100 basis points'
        ),
    })
    .strict(),
  /**
   * Only with a signed_boundary end: after both segments, each segment's
   * first page and boundary page are read again and must list the same
   * in-scope rows, in the same order, with the boundary at the same place.
   */
  z.object({ kind: z.literal('segment_reread') }).strict(),
])

/**
 * One ranked row per identity (bitget_cfd: one trader, several portfolios).
 * Each board row is one portfolio (`row_key_path`); several rows may belong
 * to one trader (`identity_path`). The board is proven complete by portfolio
 * (every portfolio read exactly once, as many as the board reports) and the
 * capture then keeps, for each identity, its best-ranked row: the staging
 * dedupe (lib/ingest/staging/validate.ts) keeps the lower rank. The kept row
 * is one real portfolio's figures, not the trader's combined performance.
 *
 * Only with a reported_total_drift board version and max_duplicate_rows 0:
 * a portfolio read twice is never tolerated, and the portfolio count must
 * equal the last reported total exactly.
 */
export const leaderboardExhaustionIdentityMergeSchema = z
  .object({
    kind: z.literal('best_rank'),
    /** Path, inside one row, of the identity the ranking keeps one row for. */
    identity_path: payloadPathSchema,
  })
  .strict()

/**
 * A ranked snapshot with anonymous placeholder rows (bitfinex rankings).
 *
 * The response is one published snapshot of the board: every row carries the
 * snapshot timestamp (`timestamp_path`) and its 1-based rank (`rank_path`).
 * Some rows are anonymous placeholders whose row key is one of
 * `placeholder_keys` (bitfinex "-"): they hold a rank but no identity, so they
 * are never published. The board is complete when the rows come from exactly
 * one snapshot, their ranks are exactly 1..N (no gap, no repeat) over all N
 * rows including the placeholders, no identity row repeats, and the only rows
 * the capture does not accept are the placeholders (counted and recorded, not
 * rejected).
 *
 * Only with a short_page end, a first-page re-read and max_duplicate_rows 0.
 */
export const leaderboardExhaustionRankedSnapshotSchema = z
  .object({
    kind: z.literal('contiguous_rank'),
    /** Path, inside one row, of the snapshot timestamp (an integer). */
    timestamp_path: payloadPathSchema,
    /** Path, inside one row, of its 1-based rank (an integer). */
    rank_path: payloadPathSchema,
    /** Row keys that mark an anonymous placeholder row. */
    placeholder_keys: z.array(z.string().min(1).max(256)).min(1).max(8),
  })
  .strict()

/** The per-source capture contract for exhausted completeness (reviewed, DB-registered). */
export const leaderboardExhaustionDeclarationSchema = z
  .object({
    completeness_mode: z.literal('exhausted'),
    /** Payload path of the upstream row array; [] when the payload is the array. */
    list_path: listPathSchema,
    /** Path, inside one row, of its stable key (one per board row). */
    row_key_path: payloadPathSchema,
    /**
     * signed_boundary only: the key of a row that has nothing at row_key_path
     * (bitget_futures: a type 2 row keys by portfolioId, a type 1 row has no
     * portfolioId and keys by traderUid). The two key spaces are kept apart.
     */
    row_key_fallback_path: payloadPathSchema.optional(),
    end_signal: leaderboardExhaustionEndSignalSchema,
    board_version: leaderboardExhaustionBoardVersionSchema,
    /** Cross-page duplicate rows the contract tolerates (0 = none). */
    max_duplicate_rows: safeNonNegativeIntegerSchema,
    /** Absent: one ranked row per row key (every contract before bitget_cfd). */
    identity_merge: leaderboardExhaustionIdentityMergeSchema.optional(),
    /** Absent: no snapshot/rank proof (every contract before bitfinex). */
    ranked_snapshot: leaderboardExhaustionRankedSnapshotSchema.optional(),
  })
  .strict()
  .refine(
    (declaration) =>
      declaration.identity_merge === undefined ||
      ((declaration.board_version.kind === 'reported_total_drift' ||
        declaration.board_version.kind === 'segment_reread') &&
        declaration.max_duplicate_rows === 0),
    'identity_merge requires a reported_total_drift or segment_reread board version and max_duplicate_rows 0'
  )
  .refine(
    (declaration) =>
      (declaration.end_signal.kind === 'signed_boundary') ===
        (declaration.board_version.kind === 'segment_reread') &&
      (declaration.end_signal.kind === 'signed_boundary' ||
        declaration.row_key_fallback_path === undefined) &&
      (declaration.end_signal.kind !== 'signed_boundary' || declaration.max_duplicate_rows === 0),
    'signed_boundary goes with segment_reread and max_duplicate_rows 0; only it may declare row_key_fallback_path'
  )
  .refine(
    (declaration) =>
      declaration.end_signal.kind !== 'reported_total_pages' ||
      declaration.board_version.kind !== 'reported_total_drift',
    'a reported_total_pages end signal requires a fixed total, not a reported_total_drift board'
  )
  .refine(
    (declaration) =>
      declaration.ranked_snapshot === undefined ||
      (declaration.identity_merge === undefined &&
        declaration.end_signal.kind === 'short_page' &&
        declaration.board_version.kind === 'first_page_reread' &&
        declaration.max_duplicate_rows === 0),
    'ranked_snapshot requires a short_page end, a first_page_reread board version, max_duplicate_rows 0 and no identity_merge'
  )

export type LeaderboardExhaustionDeclaration = z.infer<
  typeof leaderboardExhaustionDeclarationSchema
>

/**
 * Why the database will not record an exhaustion proof made under
 * `captured`, judged against the source's registered declaration
 * (arena.leaderboard_exhaustion_contracts; null = no row). The database
 * compares the two as jsonb (arena.leaderboard_exhaustion_completeness_holds),
 * so equal strict-canonical JSON is the same test. null = registered exactly.
 *
 * The worker asks this before it finalizes an attempt as exhausted: a proof
 * that only the adapter believes in must fail the attempt with this reason,
 * not abort the finalization transaction and leave the attempt open.
 */
export function exhaustionRegistrationIssue(
  captured: LeaderboardExhaustionDeclaration,
  registered: unknown
): string | null {
  if (registered === null || registered === undefined) {
    return 'no exhaustion contract is registered for the source (arena.leaderboard_exhaustion_contracts)'
  }
  let same: boolean
  try {
    same = strictCanonicalJson(registered) === strictCanonicalJson(captured)
  } catch {
    same = false
  }
  return same ? null : 'the registered exhaustion contract differs from the adapter declaration'
}

const exhaustionPageSchema = z
  .object({
    ordinal: safePositiveIntegerSchema,
    request_sha256: sha256Schema,
    response_sha256: sha256Schema,
    row_count: safeNonNegativeIntegerSchema,
    /** sha256 of the strict-canonical JSON array of this page's row keys, in order. */
    row_keys_sha256: sha256Schema,
    /**
     * The end-signal value read from this page; null for short_page, and for
     * reported_total_pages on the empty page past the end when it reports no total.
     */
    end_signal_value: signalScalarSchema,
    /** sha256 of the canonical version token; null unless board_version is token. */
    version_token_sha256: sha256Schema.nullable(),
  })
  .strict()

/** The two segments of a signed_boundary read: 1 descending, 2 ascending. */
const segmentSchema = z.union([z.literal(1), z.literal(2)])

/**
 * A signed_boundary page: the shared page facts plus where its segment's
 * scope ends. leading_in_scope_rows counts the rows before the page's first
 * out-of-scope row (row_count when it has none); in_scope_rows counts every
 * in-scope row of the page; order_breaks counts adjacent rows of the segment
 * (the previous page's last row included) out of the segment's order. The
 * in-scope keys are hashed apart from the page's keys, because the rows past
 * a boundary are a tie in no stable order.
 */
const segmentedPageSchema = exhaustionPageSchema
  .extend({
    segment: segmentSchema,
    segment_page_index: safePositiveIntegerSchema,
    in_scope_rows: safeNonNegativeIntegerSchema,
    leading_in_scope_rows: safeNonNegativeIntegerSchema,
    order_breaks: safeNonNegativeIntegerSchema,
    /** sha256 of the strict-canonical JSON array of the page's in-scope row keys, in order. */
    in_scope_keys_sha256: sha256Schema,
  })
  .strict()

const segmentRereadSchema = z
  .object({
    segment: segmentSchema,
    segment_page_index: safePositiveIntegerSchema,
    request_sha256: sha256Schema,
    response_sha256: sha256Schema,
    http_status: z
      .number()
      .refine((value) => Number.isSafeInteger(value) && value >= 100 && value <= 599),
    leading_in_scope_rows: safeNonNegativeIntegerSchema,
    in_scope_keys_sha256: sha256Schema,
  })
  .strict()

const rereadSchema = z
  .object({
    request_sha256: sha256Schema,
    response_sha256: sha256Schema,
    http_status: z
      .number()
      .refine((value) => Number.isSafeInteger(value) && value >= 100 && value <= 599),
    row_keys_sha256: sha256Schema,
  })
  .strict()

export const leaderboardExhaustionCompletenessSchema = z
  .object({
    data_contract: z.literal(LEADERBOARD_EXHAUSTION_COMPLETENESS_CONTRACT),
    declaration: leaderboardExhaustionDeclarationSchema,
    /** signed_boundary declarations record segmented pages; every other declaration plain ones. */
    pages: z.array(z.union([segmentedPageSchema, exhaustionPageSchema])).min(1),
    /**
     * Present exactly when the declaration is signed_boundary: the rows in
     * the proven scope and the rows past a boundary (observed = both). The
     * row_keys block then counts only the in-scope rows.
     */
    scope: z
      .object({
        in_scope_rows: safeNonNegativeIntegerSchema,
        excluded_rows: safeNonNegativeIntegerSchema,
      })
      .strict()
      .optional(),
    row_keys: z
      .object({
        observed: safeNonNegativeIntegerSchema,
        distinct: safeNonNegativeIntegerSchema,
        duplicate: safeNonNegativeIntegerSchema,
      })
      .strict(),
    /**
     * Present exactly when the declaration has identity_merge: the distinct
     * identities among the rows, and the rows merged into another row of the
     * same identity (distinct row keys - identities).
     */
    identity_merge: z
      .object({
        identities: safeNonNegativeIntegerSchema,
        merged_rows: safeNonNegativeIntegerSchema,
      })
      .strict()
      .optional(),
    /**
     * Present exactly when the declaration has ranked_snapshot. row_keys then
     * counts the identity rows only; the placeholder rows are counted here.
     * Ranks and timestamps are over every row, placeholders included.
     */
    ranked_snapshot: z
      .object({
        placeholder_rows: safeNonNegativeIntegerSchema,
        /** Distinct snapshot timestamps among the rows (1 = one snapshot). */
        snapshot_timestamps: safeNonNegativeIntegerSchema,
        /** The largest snapshot timestamp seen (0 when there is no row). */
        latest_timestamp: safeNonNegativeIntegerSchema,
        rank_min: safeNonNegativeIntegerSchema,
        rank_max: safeNonNegativeIntegerSchema,
        distinct_ranks: safeNonNegativeIntegerSchema,
      })
      .strict()
      .optional(),
    board_version: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('token') }).strict(),
      z
        .object({
          kind: z.literal('first_page_reread'),
          /** null when the re-read request failed: stability is then unproven. */
          reread: rereadSchema.nullable(),
        })
        .strict(),
      z
        .object({
          kind: z.literal('reported_total_drift'),
          /** The board total each page reported: smallest, largest, and the last page's. */
          reported_totals: z
            .object({
              min: safeNonNegativeIntegerSchema,
              max: safeNonNegativeIntegerSchema,
              last: safeNonNegativeIntegerSchema,
            })
            .strict(),
        })
        .strict(),
      z
        .object({
          kind: z.literal('segment_reread'),
          /** Each segment's first page and, when it is another page, its boundary page. */
          rereads: z.array(segmentRereadSchema).min(2).max(4),
        })
        .strict(),
    ]),
  })
  .strict()

export type LeaderboardExhaustionCompleteness = z.infer<
  typeof leaderboardExhaustionCompletenessSchema
>

/** The manifest facts the completeness block is checked against. */
export interface LeaderboardExhaustionManifestFacts {
  termination_reason: string
  configured_page_size: number | null
  population_report_state: 'consistent' | 'conflicting' | 'unknown'
  source_pages: ReadonlyArray<{
    ordinal: number
    request_sha256: string | null
    payload_sha256: string
    source_row_count: number
  }>
  observed_row_count: number
  accepted_population: number
  rejected_row_count: number
  deduplicated_row_count: number
}

/**
 * Structural binding: the block describes exactly the manifest's pages. A
 * violation makes the manifest itself invalid (it cannot be built).
 */
export function exhaustionBindingIssues(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): string[] {
  const issues: string[] = []
  if (completeness.pages.length !== facts.source_pages.length) {
    issues.push('completeness pages must bind every source page')
    return issues
  }
  for (const [index, page] of completeness.pages.entries()) {
    const source = facts.source_pages[index]
    if (
      page.ordinal !== index + 1 ||
      source.ordinal !== index + 1 ||
      page.request_sha256 !== source.request_sha256 ||
      page.response_sha256 !== source.payload_sha256 ||
      page.row_count !== source.source_row_count
    ) {
      issues.push(`completeness page ${index + 1} does not bind its source page`)
    }
  }
  const declaration = completeness.declaration
  for (const page of completeness.pages) {
    if (declaration.end_signal.kind === 'short_page' && page.end_signal_value !== null) {
      issues.push('short_page completeness records no end-signal value')
      break
    }
    if ((declaration.board_version.kind === 'token') !== (page.version_token_sha256 !== null)) {
      issues.push('version tokens are recorded exactly when the board version is a token')
      break
    }
  }
  if (completeness.board_version.kind !== declaration.board_version.kind) {
    issues.push('board version evidence must follow the declaration')
  }
  if ((declaration.identity_merge === undefined) !== (completeness.identity_merge === undefined)) {
    issues.push(
      'identity merge evidence is recorded exactly when the declaration merges identities'
    )
  }
  if (
    (declaration.ranked_snapshot === undefined) !==
    (completeness.ranked_snapshot === undefined)
  ) {
    issues.push(
      'ranked snapshot evidence is recorded exactly when the declaration ranks a snapshot'
    )
  }
  const segmented = declaration.end_signal.kind === 'signed_boundary'
  if (completeness.pages.some((page) => isSegmentedPage(page) !== segmented)) {
    issues.push('pages record segments exactly when the declaration is signed_boundary')
  }
  if ((completeness.scope !== undefined) !== segmented) {
    issues.push('scope evidence is recorded exactly when the declaration is signed_boundary')
  }
  // ranked_snapshot: row_keys counts the identity rows; with the placeholder
  // rows they make up every observed row.
  const placeholderRows = completeness.ranked_snapshot?.placeholder_rows ?? 0
  if (completeness.scope !== undefined) {
    // signed_boundary: the row keys count the in-scope rows; the excluded
    // rows make up the rest.
    if (
      completeness.row_keys.observed !== completeness.scope.in_scope_rows ||
      completeness.scope.in_scope_rows + completeness.scope.excluded_rows !==
        facts.observed_row_count
    ) {
      issues.push('in-scope and excluded rows must equal the observed row count')
    }
  } else if (completeness.row_keys.observed + placeholderRows !== facts.observed_row_count) {
    issues.push('row-key observations must equal the observed row count')
  }
  if (
    completeness.row_keys.distinct > completeness.row_keys.observed ||
    completeness.row_keys.duplicate !==
      completeness.row_keys.observed - completeness.row_keys.distinct
  ) {
    issues.push('duplicate row keys must equal observed minus distinct keys')
  }
  return issues
}

/** The declared end signal says "more" on every page but the last and "end" on the last. */
export function exhaustionEndSignalHolds(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  const pages = completeness.pages
  const last = pages[pages.length - 1]
  const signal = completeness.declaration.end_signal
  switch (signal.kind) {
    case 'flag': {
      const isEnd = (value: unknown) => signal.end_values.some((end) => Object.is(end, value))
      if (!isEnd(last.end_signal_value)) return false
      if (pages.slice(0, -1).some((page) => isEnd(page.end_signal_value))) return false
      return (
        (facts.termination_reason === 'cursor_exhausted' && last.row_count > 0) ||
        (facts.termination_reason === 'empty_page' && last.row_count === 0)
      )
    }
    case 'page_count':
      return (
        facts.termination_reason === 'reported_page_count_reached' &&
        last.row_count > 0 &&
        pages.every((page) => page.end_signal_value === pages.length)
      )
    case 'short_page': {
      const pageSize = facts.configured_page_size
      if (pageSize === null) return false
      if (pages.slice(0, -1).some((page) => page.row_count !== pageSize)) return false
      return (
        (facts.termination_reason === 'short_page' &&
          last.row_count > 0 &&
          last.row_count < pageSize) ||
        (facts.termination_reason === 'empty_page' && last.row_count === 0)
      )
    }
    case 'reported_total_pages': {
      const pageSize = facts.configured_page_size
      if (pageSize === null || pageSize < 1) return false
      const total = pages[0].end_signal_value
      if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) return false
      // Pages 1..N with N = ceil(total / page size), then the empty page N + 1.
      if (pages.length !== Math.ceil(total / pageSize) + 1) return false
      if (
        pages
          .slice(0, -1)
          .some((page) => page.end_signal_value !== total || page.row_count > pageSize)
      ) {
        return false
      }
      return (
        (last.end_signal_value === total || last.end_signal_value === null) &&
        facts.termination_reason === 'empty_page' &&
        last.row_count === 0 &&
        completeness.row_keys.observed <= total
      )
    }
    case 'signed_boundary':
      return signedBoundaryEndHolds(completeness, facts)
  }
}

function boardVersionHolds(completeness: LeaderboardExhaustionCompleteness): boolean {
  const pages = completeness.pages
  if (completeness.board_version.kind === 'token') {
    const token = pages[0].version_token_sha256
    return token !== null && pages.every((page) => page.version_token_sha256 === token)
  }
  if (completeness.board_version.kind === 'reported_total_drift') {
    const declared = completeness.declaration.board_version
    if (declared.kind !== 'reported_total_drift') return false
    const totals = completeness.board_version.reported_totals
    // identity_merge declares max_duplicate_rows 0 and forbids any duplicate
    // and any distinct-vs-total gap on its own; the drift share then bounds
    // only how far the reported total may move between pages.
    const allowance =
      completeness.declaration.identity_merge === undefined
        ? Math.min(
            Math.floor((totals.last * declared.max_drift_bps) / 10_000),
            completeness.declaration.max_duplicate_rows
          )
        : Math.floor((totals.last * declared.max_drift_bps) / 10_000)
    return (
      totals.min <= totals.last &&
      totals.last <= totals.max &&
      totals.max - totals.min <= allowance &&
      Math.abs(totals.last - completeness.row_keys.distinct) <= allowance &&
      completeness.row_keys.duplicate <= allowance
    )
  }
  // segment_reread is judged with its segments (signedBoundaryHolds).
  if (completeness.board_version.kind === 'segment_reread') return false
  const reread = completeness.board_version.reread
  return (
    reread !== null &&
    reread.http_status >= 200 &&
    reread.http_status <= 299 &&
    reread.row_keys_sha256 === pages[0].row_keys_sha256
  )
}

/**
 * True only when exhaustion proves the board complete. Mirrors
 * arena.leaderboard_exhaustion_completeness_holds (the DB also requires the
 * declaration to equal the source's registered contract).
 */
export function exhaustionCompletenessHolds(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  if (exhaustionBindingIssues(completeness, facts).length > 0) return false
  if (completeness.declaration.end_signal.kind === 'signed_boundary') {
    return signedBoundaryHolds(completeness, facts)
  }
  const rows = completeness.row_keys
  const merge = completeness.identity_merge
  if (completeness.declaration.identity_merge !== undefined) {
    return merge !== undefined && identityMergeHolds(completeness, merge, facts)
  }
  if (completeness.declaration.ranked_snapshot !== undefined) {
    return rankedSnapshotHolds(completeness, facts)
  }
  return (
    facts.population_report_state === 'unknown' &&
    facts.rejected_row_count === 0 &&
    facts.accepted_population > 0 &&
    rows.distinct === facts.accepted_population &&
    rows.duplicate === facts.deduplicated_row_count &&
    rows.duplicate <= completeness.declaration.max_duplicate_rows &&
    exhaustionEndSignalHolds(completeness, facts) &&
    boardVersionHolds(completeness)
  )
}

/**
 * Why a completeness block does not prove its board complete, for the trust
 * gate's failure message. Diagnostic only: exhaustionCompletenessHolds stays
 * the single verdict, and this returns an empty list exactly when it holds.
 * Each reason carries the numbers it was judged on, so a refused capture can
 * be explained from the worker log without reading the stored manifest.
 */
export function exhaustionCompletenessFailureReasons(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): string[] {
  if (exhaustionCompletenessHolds(completeness, facts)) return []

  const declaration = completeness.declaration
  const rows = completeness.row_keys
  const version = completeness.board_version
  const pages = completeness.pages
  const last = pages[pages.length - 1]
  const reasons = exhaustionBindingIssues(completeness, facts).map((issue) => `binding: ${issue}`)

  if (facts.population_report_state !== 'unknown') {
    reasons.push(`population report is ${facts.population_report_state}, not unknown`)
  }
  if (facts.rejected_row_count !== 0) reasons.push(`rejected rows ${facts.rejected_row_count}`)
  if (facts.accepted_population < 1) reasons.push('no accepted rows')
  if (rows.duplicate > declaration.max_duplicate_rows) {
    reasons.push(`duplicate rows ${rows.duplicate} > declared ${declaration.max_duplicate_rows}`)
  }

  const proof =
    declaration.end_signal.kind === 'signed_boundary'
      ? 'signed_boundary'
      : declaration.identity_merge !== undefined
        ? 'identity_merge'
        : declaration.ranked_snapshot !== undefined
          ? 'ranked_snapshot'
          : 'plain'

  if (proof === 'plain') {
    if (rows.distinct !== facts.accepted_population) {
      reasons.push(
        `distinct row keys ${rows.distinct} != accepted population ${facts.accepted_population}`
      )
    }
    if (rows.duplicate !== facts.deduplicated_row_count) {
      reasons.push(
        `duplicate row keys ${rows.duplicate} != deduplicated rows ${facts.deduplicated_row_count}`
      )
    }
  }

  if (proof !== 'signed_boundary') {
    if (!exhaustionEndSignalHolds(completeness, facts)) {
      reasons.push(
        `end signal ${declaration.end_signal.kind} does not hold: termination=` +
          `${facts.termination_reason}, pages=${pages.length}, last page rows=${last.row_count}, ` +
          `page size=${facts.configured_page_size ?? 'null'}`
      )
    }
    if (!boardVersionHolds(completeness)) {
      if (version.kind === 'reported_total_drift') {
        const declared = declaration.board_version
        const totals = version.reported_totals
        const share =
          declared.kind === 'reported_total_drift'
            ? Math.floor((totals.last * declared.max_drift_bps) / 10_000)
            : 0
        const allowance =
          declaration.identity_merge === undefined
            ? Math.min(share, declaration.max_duplicate_rows)
            : share
        reasons.push(
          `reported_total_drift does not hold: min=${totals.min}, max=${totals.max}, ` +
            `last=${totals.last}, spread=${totals.max - totals.min}, distinct=${rows.distinct}, ` +
            `gap to last=${Math.abs(totals.last - rows.distinct)}, duplicate=${rows.duplicate}, ` +
            `allowance=${allowance}`
        )
      } else if (version.kind === 'first_page_reread') {
        reasons.push(
          version.reread === null
            ? 'first page re-read failed'
            : `first page re-read differs (http ${version.reread.http_status})`
        )
      } else {
        reasons.push(`board version ${version.kind} does not hold`)
      }
    }
  }

  // The specialised proofs check more than the shared conditions above.
  if (reasons.length === 0) reasons.push(`the ${proof} proof does not hold`)
  return reasons
}

/**
 * The identity_merge proof: every row (portfolio) read exactly once, as many
 * as the last reported total, and the only rows the capture drops are those
 * merged into a better-ranked row of the same identity. A portfolio read twice
 * is never tolerated, whatever the board's drift allowance.
 */
function identityMergeHolds(
  completeness: LeaderboardExhaustionCompleteness,
  merge: { identities: number; merged_rows: number },
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  const rows = completeness.row_keys
  const version = completeness.board_version
  return (
    completeness.declaration.max_duplicate_rows === 0 &&
    version.kind === 'reported_total_drift' &&
    facts.population_report_state === 'unknown' &&
    facts.rejected_row_count === 0 &&
    facts.accepted_population > 0 &&
    rows.duplicate === 0 &&
    rows.distinct === version.reported_totals.last &&
    merge.identities === facts.accepted_population &&
    merge.identities >= 1 &&
    merge.identities <= rows.distinct &&
    merge.merged_rows === rows.distinct - merge.identities &&
    facts.deduplicated_row_count === merge.merged_rows &&
    exhaustionEndSignalHolds(completeness, facts) &&
    boardVersionHolds(completeness)
  )
}

// ── signed_boundary: the non-zero population of a two-segment board ──

/**
 * The termination reason a signed_boundary capture records: cursor_exhausted,
 * each segment's in-scope run is exhausted at its boundary. It is an existing
 * reason on purpose: arena.leaderboard_acquisition_outcomes, pinned by the
 * worker start gate, already admits it, so no CHECK there changes (#569).
 * The reason only labels the stop; that the scope is complete is proven by
 * the declaration and the page facts (signedBoundaryEndHolds), and a
 * cursor_exhausted capture of any other declaration is judged as before.
 * The two-segment capture that records it lands separately (#715).
 */
export const SIGNED_BOUNDARY_TERMINATION_REASON = 'cursor_exhausted' as const

type ExhaustionPage = LeaderboardExhaustionCompleteness['pages'][number]
type SegmentedPage = z.infer<typeof segmentedPageSchema>

export function isSegmentedPage(page: ExhaustionPage): page is SegmentedPage {
  return 'segment' in page
}

/** Segment 1 is read with the value descending, segment 2 ascending. */
export type SignedBoundarySegment = 1 | 2

/** A row is in scope when its value is above zero (segment 1) or below zero (segment 2). */
export function signedBoundaryInScope(segment: SignedBoundarySegment, value: number): boolean {
  return segment === 1 ? value > 0 : value < 0
}

/**
 * The scope facts of one page of a segment, from its rows' keys and signed
 * values in board order. `previousValue` is the segment's previous row (the
 * last row of the previous page; null on the segment's first page). A value
 * that is not a finite number throws: the page cannot be judged.
 */
export function signedBoundaryPageFacts(
  segment: SignedBoundarySegment,
  rows: ReadonlyArray<{ key: string; value: number }>,
  previousValue: number | null
): {
  in_scope_rows: number
  leading_in_scope_rows: number
  order_breaks: number
  in_scope_keys: string[]
} {
  let leading = 0
  let leadingOpen = true
  let orderBreaks = 0
  let previous = previousValue
  const inScopeKeys: string[] = []
  for (const row of rows) {
    if (!Number.isFinite(row.value)) {
      throw new TypeError('[ingest] signed_boundary row value must be a finite number')
    }
    if (previous !== null && (segment === 1 ? row.value > previous : row.value < previous)) {
      orderBreaks += 1
    }
    previous = row.value
    if (signedBoundaryInScope(segment, row.value)) {
      inScopeKeys.push(row.key)
      if (leadingOpen) leading += 1
    } else {
      leadingOpen = false
    }
  }
  return {
    in_scope_rows: inScopeKeys.length,
    leading_in_scope_rows: leading,
    order_breaks: orderBreaks,
    in_scope_keys: inScopeKeys,
  }
}

/**
 * The segments' structure: segment 1's pages then segment 2's, each numbered
 * from one; every page in order (no order break); every page before a
 * segment's last is full and wholly in scope; each segment's last page holds
 * its boundary (an out-of-scope row) and no in-scope row after it.
 */
function signedBoundaryEndHolds(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  const pageSize = facts.configured_page_size
  if (pageSize === null || facts.termination_reason !== SIGNED_BOUNDARY_TERMINATION_REASON) {
    return false
  }
  const pages = completeness.pages
  if (!pages.every(isSegmentedPage)) return false
  // Segment 1 is read first, then segment 2.
  const firstAscending = pages.findIndex((page) => page.segment === 2)
  if (firstAscending < 1 || !pages.slice(firstAscending).every((page) => page.segment === 2)) {
    return false
  }
  for (const segment of [1, 2] as const) {
    const own = pages.filter((page) => page.segment === segment)
    for (const [index, page] of own.entries()) {
      const isLast = index === own.length - 1
      if (
        page.segment_page_index !== index + 1 ||
        page.end_signal_value !== null ||
        page.version_token_sha256 !== null ||
        page.order_breaks !== 0 ||
        page.leading_in_scope_rows > page.in_scope_rows ||
        page.in_scope_rows > page.row_count ||
        page.row_count > pageSize
      ) {
        return false
      }
      if (
        !isLast &&
        (page.row_count !== pageSize ||
          page.in_scope_rows !== page.row_count ||
          page.leading_in_scope_rows !== page.row_count)
      ) {
        return false
      }
      if (
        isLast &&
        (page.leading_in_scope_rows !== page.in_scope_rows ||
          page.leading_in_scope_rows >= page.row_count)
      ) {
        return false
      }
    }
  }
  return true
}

/**
 * The signed_boundary proof. Both segments reached their boundary in order
 * (signedBoundaryEndHolds); the in-scope rows were each read once; the
 * outcome accepted exactly them (or, with identity_merge, one row per
 * identity among them); the rows past the boundaries are counted as excluded,
 * never rejected (the outcome deduplicates the excluded and merged rows); and each segment's first page and boundary page, read again
 * after both segments, list the same in-scope rows with the boundary at the
 * same place.
 */
function signedBoundaryHolds(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  const rows = completeness.row_keys
  const scope = completeness.scope
  const version = completeness.board_version
  const pages = completeness.pages
  if (
    scope === undefined ||
    version.kind !== 'segment_reread' ||
    completeness.declaration.max_duplicate_rows !== 0 ||
    facts.population_report_state !== 'unknown' ||
    facts.rejected_row_count !== 0 ||
    facts.accepted_population < 1 ||
    rows.duplicate !== 0 ||
    !pages.every(isSegmentedPage) ||
    scope.in_scope_rows !== pages.reduce((sum, page) => sum + page.in_scope_rows, 0) ||
    !signedBoundaryEndHolds(completeness, facts)
  ) {
    return false
  }
  // The outcome's population identity (observed = accepted + rejected +
  // deduplicated, a CHECK on the worker-gate-pinned outcomes table) carries
  // the rows past the boundaries in deduplicated_row_count: neither accepted
  // nor rejected. The block records the split exactly (scope.excluded_rows,
  // identity_merge.merged_rows), so the outcome's count must equal their sum.
  const merge = completeness.identity_merge
  if (completeness.declaration.identity_merge === undefined) {
    if (
      rows.distinct !== facts.accepted_population ||
      facts.deduplicated_row_count !== scope.excluded_rows
    ) {
      return false
    }
  } else if (
    merge === undefined ||
    merge.identities !== facts.accepted_population ||
    merge.identities > rows.distinct ||
    merge.merged_rows !== rows.distinct - merge.identities ||
    facts.deduplicated_row_count !== merge.merged_rows + scope.excluded_rows
  ) {
    return false
  }
  // Exactly the expected re-reads: per segment its first page and, when it is
  // another page, its boundary page, in segment then page order.
  const expected = ([1, 2] as const).flatMap((segment) => {
    const own = pages.filter((page) => page.segment === segment)
    return own.length === 1 ? [own[0]] : [own[0], own[own.length - 1]]
  })
  if (version.rereads.length !== expected.length) return false
  return expected.every((page, index) => {
    const reread = version.rereads[index]
    return (
      reread.segment === page.segment &&
      reread.segment_page_index === page.segment_page_index &&
      reread.http_status >= 200 &&
      reread.http_status <= 299 &&
      reread.leading_in_scope_rows === page.leading_in_scope_rows &&
      reread.in_scope_keys_sha256 === page.in_scope_keys_sha256
    )
  })
}

/**
 * The ranked_snapshot proof: one snapshot, ranks exactly 1..N over every row
 * (placeholders included), no identity row read twice, and the only rows the
 * capture does not accept are the anonymous placeholders, counted apart and
 * never rejected.
 */
function rankedSnapshotHolds(
  completeness: LeaderboardExhaustionCompleteness,
  facts: LeaderboardExhaustionManifestFacts
): boolean {
  const rows = completeness.row_keys
  const snapshot = completeness.ranked_snapshot
  if (snapshot === undefined) return false
  const allRows = facts.observed_row_count
  return (
    completeness.declaration.max_duplicate_rows === 0 &&
    facts.population_report_state === 'unknown' &&
    facts.rejected_row_count === 0 &&
    facts.accepted_population > 0 &&
    rows.duplicate === 0 &&
    rows.distinct === facts.accepted_population &&
    rows.observed + snapshot.placeholder_rows === allRows &&
    facts.deduplicated_row_count === snapshot.placeholder_rows &&
    snapshot.snapshot_timestamps === 1 &&
    snapshot.latest_timestamp > 0 &&
    snapshot.rank_min === 1 &&
    snapshot.rank_max === allRows &&
    snapshot.distinct_ranks === allRows &&
    exhaustionEndSignalHolds(completeness, facts) &&
    boardVersionHolds(completeness)
  )
}
