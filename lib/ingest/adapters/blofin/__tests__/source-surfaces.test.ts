/**
 * Per-board surfaces of the shared blofin adapter (#1637). The record
 * endpoints are /uapi/v1/copy/* — the futures copy account — and answer a spot
 * uid with the trader's futures account, so the spot board must neither
 * schedule nor fetch them. The spot profile reads its own route and stays on.
 */
import type { SourceRow, SurfaceCapabilities } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import {
  supportsSourceSurface,
  UnsupportedSourceSurfaceError,
} from '../../../core/surface-capabilities'
import { blofinAdapter } from '../index'

function source(slug: string, boardKey?: string): SourceRow {
  return { slug, meta: boardKey === undefined ? {} : { boardKey } } as unknown as SourceRow
}

/** A session that fails the test if any network path is touched. */
const untouchedSession = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`session.${String(property)} must not be reached`)
    },
  }
) as FetchSession

function surfaces(src: SourceRow): Record<keyof SurfaceCapabilities, boolean> {
  return {
    profile: supportsSourceSurface(blofinAdapter, src, 'profile'),
    positions: supportsSourceSurface(blofinAdapter, src, 'positions'),
    positionHistory: supportsSourceSurface(blofinAdapter, src, 'positionHistory'),
    orders: supportsSourceSurface(blofinAdapter, src, 'orders'),
    transfers: supportsSourceSurface(blofinAdapter, src, 'transfers'),
    copiers: supportsSourceSurface(blofinAdapter, src, 'copiers'),
  }
}

describe('blofin per-board surfaces', () => {
  it('the futures board keeps its record surfaces', () => {
    const expected = {
      profile: true,
      positions: true,
      positionHistory: true,
      orders: false,
      transfers: false,
      copiers: true,
    }
    expect(surfaces(source('blofin_futures', 'futures'))).toEqual(expected)
    expect(surfaces(source('blofin_futures'))).toEqual(expected)
  })

  it('the spot board keeps its profile and exposes no record surface', () => {
    expect(surfaces(source('blofin_spot', 'spot'))).toEqual({
      profile: true,
      positions: false,
      positionHistory: false,
      orders: false,
      transfers: false,
      copiers: false,
    })
  })

  it('blofin_spot refuses record fetches before any request', async () => {
    const src = source('blofin_spot', 'spot')
    await expect(blofinAdapter.getPositions!(untouchedSession, src, '123')).rejects.toThrow(
      UnsupportedSourceSurfaceError
    )
    for (const kind of ['position_history', 'copiers'] as const) {
      const stream = blofinAdapter.getHistory!(untouchedSession, src, '123', kind, null)
      await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow(
        UnsupportedSourceSurfaceError
      )
    }
  })
})
