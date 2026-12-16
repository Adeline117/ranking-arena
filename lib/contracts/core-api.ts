/**
 * Response contracts for the core user path:
 * homepage → rankings → trader detail → period switch → search.
 *
 * Each schema lists the fields clients depend on, not every field a route sends.
 * Metrics are nullable on purpose: null means "the source did not provide this",
 * and must never be replaced by a synthetic zero.
 *
 * e2e/hermetic/api-contract.spec.ts checks real responses against these.
 */
import { z } from 'zod'
import type { UnifiedSearchResponse } from '@/lib/search/contracts'
import type { PublicTradersListResponse } from '@/lib/contracts/traders-list'
import type { PublicRankingsData } from '@/lib/contracts/rankings'
import type { TraderDetailProfile, TraderDetailResponseData } from '@/lib/contracts/trader-detail'
import type {
  EmptySearchSuggestionsData,
  SearchSuggestionsData,
} from '@/lib/contracts/search-suggestions'

const nullableNumber = z.number().nullable()
const nullableString = z.string().nullable()

export const PeriodSchema = z.enum(['7D', '30D', '90D'])
/** /api/rankings also serves the 90D/30D/7D composite (`window=composite`). */
export const RankingsWindowSchema = z.enum(['7D', '30D', '90D', 'COMPOSITE'])

const SourceFreshnessSchema = z.object({
  source: z.string().min(1),
  updated_at: nullableString,
  is_stale: z.boolean(),
  age_seconds: nullableNumber,
})

const optionalNullableNumber = nullableNumber.optional()
const optionalNullableString = nullableString.optional()

/**
 * One /api/traders row. The required fields are the core-path contract; the
 * optional ones are trust/ranking signals the homepage renders (movement
 * arrows, NEW, copiers, Verified/anti-gaming badges, bot + style, Sharpe).
 * Both the SSR first paint and the client refresh map rows through
 * `toUiTrader()` (app/components/ranking/toUiTrader.ts), whose input type is
 * inferred from this schema, so the two paths cannot drift apart again.
 */
export const TradersListRowSchema = z.object({
  id: z.string().min(1),
  handle: nullableString,
  source: z.string().min(1),
  rank: z.number().int().positive(),
  roi: nullableNumber,
  pnl: nullableNumber,
  win_rate: nullableNumber,
  max_drawdown: nullableNumber,
  arena_score: nullableNumber,
  avatar_url: nullableString,
  /** #630: 'profitable_days' when the source's win rate is a share of days,
   *  not trades (OKX). Absent/null = per trade. */
  win_rate_basis: optionalNullableString,
  // #1033: basis of an Arena-computed ROI (gtrade); null/absent = the exchange's own.
  roi_basis: optionalNullableString,
  /** #802: verified settlement currency of pnl; absent/null = not verified. */
  pnl_currency: optionalNullableString,
  followers: nullableNumber,
  trades_count: nullableNumber,
  avatar_url_mirror: optionalNullableString,
  source_type: optionalNullableString,
  copiers: optionalNullableNumber,
  rank_change: optionalNullableNumber,
  is_new: z.boolean().optional(),
  profitability_score: optionalNullableNumber,
  risk_control_score: optionalNullableNumber,
  execution_score: optionalNullableNumber,
  score_completeness: optionalNullableString,
  trading_style: optionalNullableString,
  avg_holding_hours: optionalNullableNumber,
  style_confidence: optionalNullableNumber,
  sharpe_ratio: optionalNullableNumber,
  sortino_ratio: optionalNullableNumber,
  calmar_ratio: optionalNullableNumber,
  profit_factor: optionalNullableNumber,
  is_bot: z.boolean().optional(),
  trader_type: optionalNullableString,
  is_verified: z.boolean().optional(),
  is_verified_data: z.boolean().optional(),
  anti_gaming_flags: z.array(z.string()).optional(),
  // Public-ranking row flags (see RankingTableTypes.Trader).
  // Source watermark of the row's exchange (when its data was captured).
  updated_at: optionalNullableString,
  // #1199: this row's own data time; absent/null = fall back to updated_at.
  data_as_of: optionalNullableString,
  idle_window: z.boolean().optional(),
  mdd_contradiction: z.boolean().optional(),
  // Publication evidence grade of the row's source ('attempt_bound' = L2).
  evidence_grade: optionalNullableString,
  // #1344: this window's figures were assembled from account detail pages.
  period_derived: z.boolean().optional(),
})

export type TradersListRow = z.infer<typeof TradersListRowSchema>

/** GET /api/traders: the homepage list after hydration. */
export const TradersListResponseSchema = z.object({
  traders: z.array(TradersListRowSchema),
  timeRange: PeriodSchema,
  totalCount: nullableNumber,
  totalCountIsExact: z.boolean(),
  hasMore: z.boolean(),
  isStale: z.boolean(),
  lastUpdated: nullableString,
  availableSources: z.array(z.string()),
  source_freshness: z.array(SourceFreshnessSchema),
})

const envelope = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ success: z.literal(true), data, meta: z.object({ timestamp: z.string() }) })

/** GET /api/rankings */
export const RankingsResponseSchema = envelope(
  z.object({
    traders: z.array(
      z.object({
        platform: z.string().min(1),
        trader_key: z.string().min(1),
        display_name: nullableString,
        rank: z.number().int().positive(),
        roi: nullableNumber,
        pnl: nullableNumber,
        arena_score: nullableNumber,
        win_rate: nullableNumber,
        max_drawdown: nullableNumber,
      })
    ),
    window: RankingsWindowSchema,
    hasMore: z.boolean(),
    is_stale: z.boolean(),
    as_of: nullableString,
    source_freshness: z.array(SourceFreshnessSchema),
  })
)

/** GET /api/traders/[handle] */
export const TraderDetailResponseSchema = envelope(
  z.object({
    profile: z.object({
      handle: nullableString,
      id: z.string().min(1),
      source: z.string().min(1),
      avatar_url: nullableString,
      followers: nullableNumber,
    }),
    performance: z.object({
      roi_7d: nullableNumber,
      roi_30d: nullableNumber,
      roi_90d: nullableNumber,
      pnl: nullableNumber,
      win_rate: nullableNumber,
      max_drawdown: nullableNumber,
      arena_score_7d: nullableNumber,
      arena_score_30d: nullableNumber,
      arena_score_90d: nullableNumber,
    }),
  })
)

/** GET /api/search/suggestions */
export const SearchSuggestionsResponseSchema = envelope(
  z.object({
    query: z.string(),
    suggestions: z.array(
      z.object({
        type: z.string().min(1),
        value: z.string().min(1),
        label: z.string().min(1),
        source: z.string().optional(),
        rankingVisibility: z.string().optional(),
      })
    ),
  })
)

/** GET /api/search */
const SearchDataSchema = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  results: z.object({
    traders: z.array(
      z.object({
        id: z.string().min(1),
        type: z.literal('trader'),
        title: z.string().min(1),
        href: z.string().startsWith('/'),
      })
    ),
    posts: z.array(z.unknown()),
    users: z.array(z.unknown()),
    groups: z.array(z.unknown()),
  }),
})
export const SearchResponseSchema = envelope(SearchDataSchema)

// Each route and its clients share one transport type (UnifiedSearchResponse,
// PublicTradersListResponse, ...). If a shared type stops satisfying its
// contract, type-checking fails here instead of in production.
type Satisfies<Actual extends Contract, Contract> = Actual
export type SearchContractCheck = Satisfies<UnifiedSearchResponse, z.infer<typeof SearchDataSchema>>
export type TradersListContractCheck = Satisfies<
  PublicTradersListResponse,
  z.infer<typeof TradersListResponseSchema>
>

type RankingsContract = z.infer<typeof RankingsResponseSchema>['data']
export type RankingsContractCheck = Satisfies<PublicRankingsData, RankingsContract>

type TraderDetailContract = z.infer<typeof TraderDetailResponseSchema>['data']
/**
 * KNOWN DIVERGENCE (reported, not fixed here): the route omits
 * `profile.followers` when the source has no count, while the contract
 * requires the key with a null value. TraderDetailContractCheck covers every
 * other contract field; the expect-error line fails once the two agree.
 */
type TraderDetailNullFollowers = {
  profile: Omit<TraderDetailProfile, 'followers'> & { followers: number | null }
  performance: TraderDetailResponseData['performance']
}
export type TraderDetailContractCheck = Satisfies<TraderDetailNullFollowers, TraderDetailContract>
// @ts-expect-error -- known divergence on `profile.followers`, see above
export type TraderDetailFullCheck = Satisfies<TraderDetailResponseData, TraderDetailContract>

type SuggestionsContract = z.infer<typeof SearchSuggestionsResponseSchema>['data']
export type SearchSuggestionsContractCheck = Satisfies<SearchSuggestionsData, SuggestionsContract>
/**
 * KNOWN DIVERGENCE (reported, not fixed here): a missing or blank `q` answers
 * `{ suggestions: [] }` without the `query` key the contract requires. The
 * expect-error line fails once the empty answer satisfies the contract.
 */
// @ts-expect-error -- known divergence on the empty-query answer, see above
export type EmptySuggestionsCheck = Satisfies<EmptySearchSuggestionsData, SuggestionsContract>

export type TradersListResponse = z.infer<typeof TradersListResponseSchema>
export type RankingsResponse = z.infer<typeof RankingsResponseSchema>
export type TraderDetailResponse = z.infer<typeof TraderDetailResponseSchema>
export type SearchSuggestionsResponse = z.infer<typeof SearchSuggestionsResponseSchema>
export type SearchResponse = z.infer<typeof SearchResponseSchema>
