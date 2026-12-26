/**
 * Arena's unified trading-style categories (#1621, owner option B on #953).
 *
 * Each exchange writes its own style labels. This module maps the exact label
 * text of each source onto one small set of categories, organised by
 * dimension, so styles read the same across exchanges:
 *
 *   holding period : intraday / short-term / swing
 *   frequency      : high-frequency
 *   leverage       : high / low
 *   risk           : conservative / aggressive
 *
 * Rules:
 * - A trader gets at most one category per dimension.
 * - Labels not in the source's vocabulary are dropped. Nothing is guessed.
 * - Some labels sit in a dimension without a category we show (MEXC
 *   "Balanced" leverage, Gate 长线, XT "Long term", "Low Frequency"). They show
 *   nothing, but they still count when checking a dimension for conflicts.
 * - When a dimension holds labels that disagree (e.g. XT "Short term" and
 *   "Long term" on one trader), that dimension is omitted.
 *
 * Categories are a display aid only: never an input to the Arena Score.
 * Pure and dependency-free so both the server and the client can import it.
 */

export const STYLE_DIMENSIONS = ['holding', 'frequency', 'leverage', 'risk'] as const
export type StyleDimension = (typeof STYLE_DIMENSIONS)[number]

export const STYLE_CATEGORIES = {
  intraday: 'holding',
  short_term: 'holding',
  swing: 'holding',
  high_frequency: 'frequency',
  high_leverage: 'leverage',
  low_leverage: 'leverage',
  conservative: 'risk',
  aggressive: 'risk',
} as const satisfies Record<string, StyleDimension>
export type StyleCategory = keyof typeof STYLE_CATEGORIES

/** Every category id, in display order (holding, frequency, leverage, risk). */
export const STYLE_CATEGORY_IDS = Object.keys(STYLE_CATEGORIES) as readonly StyleCategory[]

export function isStyleCategory(value: unknown): value is StyleCategory {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STYLE_CATEGORIES, value)
}

/**
 * i18n key of each category's label. The trader page chips and the
 * leaderboard style filter both read these, so a category has one name.
 */
export const STYLE_CATEGORY_LABEL_KEYS = {
  intraday: 'styleCategoryIntraday',
  short_term: 'styleCategoryShortTerm',
  swing: 'styleCategorySwing',
  high_frequency: 'styleCategoryHighFrequency',
  high_leverage: 'styleCategoryHighLeverage',
  low_leverage: 'styleCategoryLowLeverage',
  conservative: 'styleCategoryConservative',
  aggressive: 'styleCategoryAggressive',
} as const satisfies Record<StyleCategory, string>

/**
 * The jsonb containment value that selects one category in the published
 * `style_categories` object (`{"holding":"short_term",...}`): PostgREST
 * `cs` / SQL `@>` with `{ [dimension]: category }`.
 */
export function styleCategoryContainment(category: StyleCategory): Record<string, string> {
  return { [STYLE_CATEGORIES[category]]: category }
}

/**
 * A label's place: a shown category, or a dimension with no shown category
 * (`category: null`), which only takes part in the conflict check.
 */
export type VocabularyEntry =
  | { dimension: StyleDimension; category: StyleCategory; why: string }
  | { dimension: StyleDimension; category: null; why: string }

/** Vocabulary keys are normalised label text: trimmed and case-folded. */
export function normalizeStyleLabel(label: string): string {
  return label.trim().toLowerCase()
}

const cat = (category: StyleCategory, why: string): VocabularyEntry => ({
  dimension: STYLE_CATEGORIES[category],
  category,
  why,
})
const dimOnly = (dimension: StyleDimension, why: string): VocabularyEntry => ({
  dimension,
  category: null,
  why,
})

type Vocabulary = Readonly<Record<string, VocabularyEntry>>
type Unmapped = Readonly<Record<string, string>>

/**
 * MEXC board `tags[].content` (English). Codes in brackets are MEXC's own and
 * fix what each text means; MEXC's `desc` strings are not used because they
 * are shuffled between tags in the recorded responses.
 */
const MEXC_VOCABULARY: Vocabulary = {
  'day trading': cat('intraday', '[INTRADAY] average holding under one day'),
  'short-term holding': cat('short_term', '[SHORT_TERM] average holding 1 to 7 days'),
  'steady holding': cat('swing', '[MID_TERM] average holding 7 to 28 days'),
  'high frequency': cat('high_frequency', '[1001] high trade count over the recent 7 days'),
  'low frequency': dimOnly('frequency', '[1002] low trade count; no low-frequency category'),
  'high-risk high-return': cat('high_leverage', '[HIGH_LEVERAGE] MEXC high-leverage tier'),
  conservative: cat('low_leverage', '[LOW_LEVERAGE] MEXC low-leverage tier'),
  balanced: dimOnly('leverage', '[MID_LEVERAGE] mid leverage; no mid category'),
}

const MEXC_UNMAPPED: Unmapped = {
  '~8h entries': '[EIGHT_HOUR] cadence of opening positions, not a holding period or trade count',
  '~24h entries': '[DAY] cadence of opening positions, not a holding period or trade count',
  '> 24h entries': '[MORE_DAY] cadence of opening positions, not a holding period or trade count',
  'high stress tolerance':
    '[HIGH_PRESSURE] drawdown tolerance; reading it as risk appetite is our judgment',
  'low stress tolerance':
    '[LOW_PRESSURE] drawdown tolerance; reading it as risk appetite is our judgment',
  'no stress tolerance':
    '[NO_PRESSURE] drawdown tolerance; reading it as risk appetite is our judgment',
  neutral: '[RANGE] market direction bias, no category',
  'mostly long': '[BULLS] market direction bias, no category',
  'mostly short': '[BEARS] market direction bias, no category',
  altcoins: '[MEME_CRYPTO] coin selection, no category',
  'mid-cap tokens': '[SECONDARY_CRYPTO] coin selection, no category',
  'major tokens': '[MAIN_CRYPTO] coin selection, no category',
  'multi assets': '[ALL_CRYPTO] coin selection, no category',
  trending: '[HOT_CRYPTO] coin selection, no category',
  gold: '[GOLD] instrument; code-only text, dropped by the projection anyway',
  silver: '[SILVER] instrument; code-only text, dropped by the projection anyway',
  'isolated margin': '[1010] margin mode, not a leverage level',
  'cross margin': '[1011] margin mode, not a leverage level',
  'api trading': '[1018] supports API trading; says nothing about style',
  'high pnl': '[1012] recent performance badge, not a style',
  'high roi': '[1017] recent performance badge, not a style',
  'high win rate': '[1013] recent performance badge, not a style',
  'most popular': '[1016] popularity badge, not a style',
}

/** Gate board `label_info.text[].label_name` and `style_label[].label_title` (Chinese). */
const GATE_VOCABULARY: Vocabulary = {
  短线: cat('short_term', 'short-term holding'),
  长线: dimOnly('holding', 'long-term holding; longer than swing, no category'),
  高频: cat('high_frequency', 'high trading frequency'),
  低频: dimOnly('frequency', 'low trading frequency; no low-frequency category'),
  保守: cat('conservative', 'conservative risk style'),
  激进: cat('aggressive', 'aggressive risk style'),
  重仓博弈: cat('aggressive', 'heavy-position gambling, an aggressive risk style'),
}

const GATE_UNMAPPED: Unmapped = {
  涨粉之星: 'follower-growth badge, not a style',
  highleveragename: 'untranslated i18n key, not display text; the projection drops it',
}

/** XT board `label[]` (English). */
const XT_VOCABULARY: Vocabulary = {
  'short term': cat('short_term', 'short-term holding'),
  'long term': dimOnly('holding', 'long-term holding; longer than swing, no category'),
  'low frequency': dimOnly('frequency', 'low trading frequency; no low-frequency category'),
  conservative: cat('conservative', 'conservative risk style'),
  aggressive: cat('aggressive', 'aggressive risk style'),
}

const XT_UNMAPPED: Unmapped = {}

/**
 * Bitget profile labels (Chinese): `labelVos[].name` on the trace profile
 * (traderDetailPageV2) and `publicDetail.labels[].name` on the CFD profile,
 * stored as trader_stats.extras `style_labels`. Not on the board row. Bitget's
 * label ids (`id` / `labelId`) are sequence numbers, not codes; the meaning
 * comes from Bitget's own `describe` text, quoted in each reason.
 */
const BITGET_VOCABULARY: Vocabulary = {
  // Bitget does not give a holding bound, so "under a day" (intraday) is not
  // asserted; "shorter than swing" is.
  超短线: cat('short_term', '"持仓时间极短" ultra-short holding; no stated bound, so not intraday'),
  高频: cat('high_frequency', '"交易频率更高的交易专家" higher trading frequency'),
}

const BITGET_UNMAPPED: Unmapped = {
  多元专家: '"达到5种带单币种" trades five or more coins; asset breadth, no category',
}

/**
 * HTX profile tags (English): `baseInfo.tagMappings`, a comma-separated
 * string split into trader_stats.extras `style_tags`. Not on the board row.
 */
const HTX_VOCABULARY: Vocabulary = {
  'short-term': cat('short_term', 'short-term holding'),
  prudent: cat('conservative', 'prudent, a conservative risk style'),
}

const HTX_UNMAPPED: Unmapped = {
  momentum: 'trading strategy (trend following), not one of our dimensions',
}

/** Per source family: what is mapped, and what is deliberately not. */
export const STYLE_VOCABULARIES = {
  mexc: { mapped: MEXC_VOCABULARY, unmapped: MEXC_UNMAPPED },
  gate: { mapped: GATE_VOCABULARY, unmapped: GATE_UNMAPPED },
  xt: { mapped: XT_VOCABULARY, unmapped: XT_UNMAPPED },
  bitget: { mapped: BITGET_VOCABULARY, unmapped: BITGET_UNMAPPED },
  htx: { mapped: HTX_VOCABULARY, unmapped: HTX_UNMAPPED },
} as const
export type StyleVocabularyFamily = keyof typeof STYLE_VOCABULARIES

/**
 * Serving source → vocabulary. MEXC, Gate and XT labels ride on the board row;
 * Bitget and HTX labels only on the profile stats row
 * (lib/data/serving/profile-style-labels.ts). bitget_spot has none: its
 * profile writes no stats row, and so no labels.
 */
const SOURCE_FAMILY: Readonly<Record<string, StyleVocabularyFamily>> = {
  mexc_futures: 'mexc',
  gate_futures: 'gate',
  gate_cfd: 'gate',
  xt_futures: 'xt',
  xt_spot: 'xt',
  bitget_futures: 'bitget',
  bitget_cfd: 'bitget',
  htx_futures: 'htx',
  htx_spot: 'htx',
}

export function styleVocabularyFamilyOf(source: string): StyleVocabularyFamily | null {
  return SOURCE_FAMILY[source] ?? null
}

/**
 * A trader's categories keyed by dimension, at most one per dimension: the
 * shape stored on the trader by the ingest worker and carried through the
 * publication score rows into score_factors.style_categories.
 */
export type StyleCategoriesByDimension = Partial<Record<StyleDimension, StyleCategory>>

export interface TradingStyleCategory {
  dimension: StyleDimension
  category: StyleCategory
  /** The exchange's labels this category was derived from, as written. */
  sourceLabels: string[]
}

/**
 * The unified categories for one trader's labels from `source`, in dimension
 * order. Empty for an unknown source or when nothing maps.
 */
export function categorize(source: string, labels: readonly unknown[]): TradingStyleCategory[] {
  const family = styleVocabularyFamilyOf(source)
  if (!family) return []
  const vocabulary: Vocabulary = STYLE_VOCABULARIES[family].mapped

  const byDimension = new Map<
    StyleDimension,
    { categories: Set<StyleCategory | null>; labels: string[] }
  >()
  for (const raw of labels) {
    if (typeof raw !== 'string') continue
    const entry = vocabulary[normalizeStyleLabel(raw)]
    if (!entry) continue
    const slot = byDimension.get(entry.dimension) ?? { categories: new Set(), labels: [] }
    slot.categories.add(entry.category)
    const text = raw.trim()
    if (!slot.labels.includes(text)) slot.labels.push(text)
    byDimension.set(entry.dimension, slot)
  }

  const out: TradingStyleCategory[] = []
  for (const dimension of STYLE_DIMENSIONS) {
    const slot = byDimension.get(dimension)
    // One agreeing category only; disagreement (including with a
    // dimension-only label) omits the dimension.
    if (!slot || slot.categories.size !== 1) continue
    const [category] = slot.categories
    if (category === null) continue
    out.push({ dimension, category, sourceLabels: slot.labels })
  }
  return out
}
