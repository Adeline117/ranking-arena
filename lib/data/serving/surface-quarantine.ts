import type { RecordKind } from './types'

/**
 * Record surfaces that must not be shown for a source, whatever is stored.
 *
 * The trader page offers a record tab when arena.mv_source_capabilities finds
 * any stored row for the source, and arena_records_page reads the stored rows
 * as they are. For the pairs below the stored rows (and any on-demand fetch)
 * came from the exchange's FUTURES copy-trading endpoints, which answer a spot
 * or CFD trader with that person's futures account (#1637, production rows
 * read 2026-12-18). Those rows belong to another account, so the tab is
 * withheld and the records API answers empty, before any stored row or
 * on-demand fetch is read.
 *
 * Keyed by arena.sources.slug. The ingest side declares the same pairs per
 * board in the adapters' supportsSurface (lib/ingest/adapters/{bitget,blofin});
 * a pair leaves this list only when the source's own endpoints are wired AND
 * the rows stored from the futures endpoints are gone.
 */
const QUARANTINED_SOURCE_SURFACES: Readonly<Record<string, readonly RecordKind[]>> = Object.freeze({
  bitget_spot: ['positions', 'position_history', 'copiers'],
  bitget_cfd: ['positions', 'position_history', 'copiers'],
  blofin_spot: ['positions', 'position_history', 'copiers'],
})

export function isSourceSurfaceQuarantined(source: string, kind: RecordKind): boolean {
  return (
    Object.prototype.hasOwnProperty.call(QUARANTINED_SOURCE_SURFACES, source) &&
    QUARANTINED_SOURCE_SURFACES[source].includes(kind)
  )
}

/** Every quarantined (source, kind) pair, for tests that bind both sides. */
export function quarantinedSourceSurfaces(): Array<{ source: string; kind: RecordKind }> {
  return Object.entries(QUARANTINED_SOURCE_SURFACES).flatMap(([source, kinds]) =>
    kinds.map((kind) => ({ source, kind }))
  )
}
