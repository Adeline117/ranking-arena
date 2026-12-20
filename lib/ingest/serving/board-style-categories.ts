/**
 * Unified trading-style categories per trader, from the native board row
 * (#1621, owner option B on #953; owner 12-19: the filter covers MEXC, Gate
 * and XT).
 *
 * When a native board of one of those sources is published, each row's own
 * style labels (read exactly as the first screen reads them,
 * boardStyleLabels) are mapped by categorize() and stored on the trader:
 *
 *   arena.traders.meta.style_categories    { holding?, frequency?, leverage?, risk? }
 *   arena.traders.meta.style_categories_at the board's scraped_at, as the database wrote it
 *
 * Stored per trader rather than read off the entry, because a derived board
 * (MEXC 30D / 90D) synthesizes its rows without labels: the rank publication
 * reads the trader's categories for every window, while they are fresh.
 *
 * Written on every native row of those sources, an empty object included, so
 * a trader whose labels disappeared loses the old categories at the next
 * crawl instead of keeping them until they expire. Never written from a
 * derived board, and never for another source (Bitget / HTX labels live on
 * the profile, not the board row). A display and filter aid only: nothing
 * here is a score input.
 */

import { boardStyleLabels } from '@/lib/data/serving/board-extras'
import {
  categorize,
  styleVocabularyFamilyOf,
  type StyleCategory,
  type StyleDimension,
  type StyleVocabularyFamily,
} from '@/lib/rankings/trading-style-categories'
import type { ParsedLeaderboardRow } from '../core/types'

export const STYLE_CATEGORIES_META_KEY = 'style_categories'
export const STYLE_CATEGORIES_AT_META_KEY = 'style_categories_at'

/** The vocabulary families whose board rows carry the exchange's labels. */
const BOARD_LABEL_FAMILIES: ReadonlySet<StyleVocabularyFamily> = new Set(['mexc', 'gate', 'xt'])

export type StyleCategoriesByDimension = Partial<Record<StyleDimension, StyleCategory>>

/** True for a source whose native board rows are categorized. */
export function categorizesBoardStyle(source: string): boolean {
  const family = styleVocabularyFamilyOf(source)
  return family !== null && BOARD_LABEL_FAMILIES.has(family)
}

/**
 * One row's categories, one key per dimension that maps without conflict.
 * Empty when nothing maps. Null for a source that is not categorized.
 */
export function boardStyleCategories(
  source: string,
  raw: Record<string, unknown> | null | undefined,
  timeframe?: number
): StyleCategoriesByDimension | null {
  if (!categorizesBoardStyle(source)) return null
  const out: StyleCategoriesByDimension = {}
  for (const item of categorize(source, boardStyleLabels(source, raw, timeframe) ?? [])) {
    out[item.dimension] = item.category
  }
  return out
}

/**
 * The rows to upsert into arena.traders for one native board: each row of a
 * categorized source gets its categories and the board time merged into its
 * traderMeta (other traderMeta keys kept). Rows of any other source are
 * returned unchanged, as the same array.
 */
export function withBoardStyleCategories(
  source: string,
  timeframe: number,
  scrapedAt: string,
  rows: ParsedLeaderboardRow[]
): ParsedLeaderboardRow[] {
  if (!categorizesBoardStyle(source)) return rows
  return rows.map((row) => ({
    ...row,
    traderMeta: {
      ...(row.traderMeta ?? {}),
      [STYLE_CATEGORIES_META_KEY]: boardStyleCategories(source, row.raw, timeframe) ?? {},
      [STYLE_CATEGORIES_AT_META_KEY]: scrapedAt,
    },
  }))
}
