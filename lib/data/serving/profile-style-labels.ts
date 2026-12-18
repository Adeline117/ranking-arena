/**
 * Bitget and HTX style labels for the trader page (#1621, PR-A).
 *
 * MEXC, Gate and XT send their style labels on the board row (board-extras.ts,
 * `exchange_style_labels`). Bitget and HTX send them only on the trader's
 * profile, which the ingest stores in that timeframe's arena.trader_stats.extras:
 *   bitget_futures / bitget_cfd → `style_labels` (labelVos[].name / labels[].name)
 *   htx_futures / htx_spot      → `style_tags`   (tagMappings split on ',')
 * (lib/ingest/adapters/{bitget,htx}/parsers.ts). Both parsers write the 90D row:
 * HTX boards are 90D-only, and Bitget fetches the timeframe-independent detail
 * for every window it captures, 90D included.
 *
 * Read through public.arena_core_modules, which returns the full extras only
 * for a row captured within 48 hours; an older row comes back with an
 * allowlist that has no labels, and then nothing is shown. Only the label
 * strings are lifted out; everything else the RPC returns is discarded. The
 * labels are a display aid (categorized on the page), never a score input.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'
import { logRpcError } from './log-rpc-error'
import { MAX_EXCHANGE_STYLE_LABELS } from './board-extras'

/** Source → the stats extras key its profile parser writes the labels to. */
const PROFILE_STYLE_LABEL_KEYS: Readonly<Record<string, 'style_labels' | 'style_tags'>> = {
  bitget_futures: 'style_labels',
  bitget_cfd: 'style_labels',
  htx_futures: 'style_tags',
  htx_spot: 'style_tags',
}

/** The stats row the labels are read from. */
export const PROFILE_STYLE_LABELS_TIMEFRAME = 90

/**
 * The labels are optional; past this the read is abandoned so a slow read can
 * only cost the chips, never the first screen.
 */
export const PROFILE_STYLE_LABELS_DEADLINE_MS = 1_500

export function sourceHasProfileStyleLabels(source: string): boolean {
  return source in PROFILE_STYLE_LABEL_KEYS
}

/**
 * The source's labels from a stats extras object: strings only, trimmed,
 * empty and duplicate values dropped, at most MAX_EXCHANGE_STYLE_LABELS.
 * Empty when the source has no profile labels or the extras carry none.
 */
export function profileStyleLabelsFromStatsExtras(source: string, extras: unknown): string[] {
  const key = PROFILE_STYLE_LABEL_KEYS[source]
  if (!key || !extras || typeof extras !== 'object' || Array.isArray(extras)) return []
  const values = (extras as Record<string, unknown>)[key]
  if (!Array.isArray(values)) return []
  const out: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (text.length === 0 || out.includes(text)) continue
    out.push(text)
    if (out.length === MAX_EXCHANGE_STYLE_LABELS) break
  }
  return out
}

/**
 * The trader's profile style labels, as the exchange wrote them. Other
 * sources cost no query. A failed, stale or slow read yields [] and never
 * rejects: RPC errors, thrown reads and timeouts are logged, and the chips are
 * simply not shown.
 */
export async function fetchProfileStyleLabels(
  supabase: SupabaseClient,
  source: string,
  exchangeTraderId: string,
  deadlineMs: number = PROFILE_STYLE_LABELS_DEADLINE_MS
): Promise<string[]> {
  if (!sourceHasProfileStyleLabels(source)) return []

  const controller = new AbortController()
  let expired = false
  // Never rejects: a thrown read is logged here, so a read that loses the race
  // to the deadline cannot surface as an unhandled rejection later.
  const read = (async (): Promise<string[]> => {
    try {
      const { data, error } = await supabase
        .rpc('arena_core_modules', {
          p_source: source,
          p_trader: exchangeTraderId,
          p_timeframe: PROFILE_STYLE_LABELS_TIMEFRAME,
        })
        .abortSignal(controller.signal)
      if (expired) return []
      logRpcError('arena_core_modules', error)
      if (error || !data || typeof data !== 'object') return []
      return profileStyleLabelsFromStatsExtras(source, (data as Record<string, unknown>).extras)
    } catch (err) {
      if (!expired) {
        logger.warn(
          `[serving] profile style labels read for ${source} failed:`,
          err instanceof Error ? err.message : String(err)
        )
      }
      return []
    }
  })()

  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      controller.abort()
      logger.warn(`[serving] profile style labels read for ${source} exceeded ${deadlineMs}ms`)
      resolve([])
    }, deadlineMs)
  })
  try {
    return await Promise.race([read, deadline])
  } finally {
    clearTimeout(timer)
  }
}
