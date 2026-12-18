/**
 * Surface quarantine (#1637): the serving list and the adapters' per-board
 * capability must name the same (source, surface) pairs, and the capability
 * matrix must withhold a quarantined surface even when rows are stored.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { SourceRow, SurfaceCapabilities } from '@/lib/ingest/core/types'
import { supportsSourceSurface } from '@/lib/ingest/core/surface-capabilities'
import { bitgetAdapter } from '@/lib/ingest/adapters/bitget'
import { blofinAdapter } from '@/lib/ingest/adapters/blofin'
import { getSourceCapabilities } from '../capabilities'
import { isSourceSurfaceQuarantined, quarantinedSourceSurfaces } from '../surface-quarantine'
import type { RecordKind } from '../types'

const SURFACE_OF: Record<RecordKind, keyof SurfaceCapabilities> = {
  positions: 'positions',
  position_history: 'positionHistory',
  orders: 'orders',
  transfers: 'transfers',
  copiers: 'copiers',
}

/** The registry rows as production has them (slug, adapter, board). */
const SOURCES = {
  bitget_futures: { adapter: bitgetAdapter, boardKey: 'futures' },
  bitget_spot: { adapter: bitgetAdapter, boardKey: 'spot' },
  bitget_cfd: { adapter: bitgetAdapter, boardKey: 'cfd' },
  blofin_futures: { adapter: blofinAdapter, boardKey: 'futures' },
  blofin_spot: { adapter: blofinAdapter, boardKey: 'spot' },
} as const

function sourceRow(slug: keyof typeof SOURCES): SourceRow {
  return { slug, meta: { boardKey: SOURCES[slug].boardKey } } as unknown as SourceRow
}

describe('surface quarantine', () => {
  it('names exactly the spot and CFD record surfaces read from futures endpoints', () => {
    expect(quarantinedSourceSurfaces()).toEqual(
      ['bitget_spot', 'bitget_cfd', 'blofin_spot'].flatMap((source) =>
        (['positions', 'position_history', 'copiers'] as const).map((kind) => ({ source, kind }))
      )
    )
    expect(isSourceSurfaceQuarantined('bitget_futures', 'positions')).toBe(false)
    expect(isSourceSurfaceQuarantined('blofin_futures', 'copiers')).toBe(false)
    expect(isSourceSurfaceQuarantined('toString', 'positions')).toBe(false)
  })

  it('every quarantined pair is also off in the adapter, so it is not captured either', () => {
    for (const { source, kind } of quarantinedSourceSurfaces()) {
      const entry = SOURCES[source as keyof typeof SOURCES]
      expect(entry).toBeDefined()
      expect(
        supportsSourceSurface(
          entry.adapter,
          sourceRow(source as keyof typeof SOURCES),
          SURFACE_OF[kind]
        )
      ).toBe(false)
    }
  })

  it('every record surface the adapters still capture for these exchanges is not quarantined', () => {
    for (const slug of Object.keys(SOURCES) as Array<keyof typeof SOURCES>) {
      for (const kind of Object.keys(SURFACE_OF) as RecordKind[]) {
        const captured = supportsSourceSurface(
          SOURCES[slug].adapter,
          sourceRow(slug),
          SURFACE_OF[kind]
        )
        if (captured) expect(isSourceSurfaceQuarantined(slug, kind)).toBe(false)
      }
    }
  })

  it('the capability matrix withholds a quarantined surface although rows are stored', async () => {
    const stored = { positions: true, position_history: true, copiers: true, orders: false }
    const supabase = {
      rpc: jest.fn().mockResolvedValue({
        data: {
          bitget_spot: { surfaces: stored, timeframesNative: [7, 30, 90] },
          bitget_futures: { surfaces: stored, timeframesNative: [7, 30, 90] },
        },
        error: null,
      }),
    } as unknown as SupabaseClient

    const capabilities = await getSourceCapabilities(supabase)

    expect(capabilities.bitget_spot.surfaces).toEqual({
      positions: false,
      position_history: false,
      orders: false,
      transfers: false,
      copiers: false,
    })
    expect(capabilities.bitget_futures.surfaces).toEqual({
      positions: true,
      position_history: true,
      orders: false,
      transfers: false,
      copiers: true,
    })
  })
})
