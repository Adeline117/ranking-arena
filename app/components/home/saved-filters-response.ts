import type { SavedFilter } from '../premium/AdvancedFilter'

/**
 * `/api/saved-filters` is served through `withAuth`, which wraps a handler's
 * return value as `{ success, data }`. These readers are the only place that
 * knows that envelope, so a caller cannot read the wrong level again.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asSavedFilter(value: unknown): SavedFilter | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null
  if (!isRecord(value.filter_config)) return null
  return value as unknown as SavedFilter
}

function payload(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || !isRecord(body.data)) return null
  return body.data
}

/** The row returned by POST, or null when the response carries none. */
export function readSavedFilter(body: unknown): SavedFilter | null {
  return asSavedFilter(payload(body)?.filter)
}

/** The rows returned by GET. Malformed rows are dropped, never rendered. */
export function readSavedFilterList(body: unknown): SavedFilter[] {
  const filters = payload(body)?.filters
  if (!Array.isArray(filters)) return []
  return filters.map(asSavedFilter).filter((f): f is SavedFilter => f !== null)
}
