/**
 * Per-board surfaces of the shared bitget adapter (#1637). The record
 * endpoints and the trace profile family are the futures copy-trading family;
 * they answer a spot or CFD trader with that person's futures account, so
 * those boards must neither schedule nor fetch them.
 */
import type { SourceRow, SurfaceCapabilities } from '../../../core/types'
import type { FetchSession } from '../../../fetch/types'
import {
  supportsSourceSurface,
  UnsupportedSourceSurfaceError,
} from '../../../core/surface-capabilities'
import { bitgetAdapter } from '../index'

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
    profile: supportsSourceSurface(bitgetAdapter, src, 'profile'),
    positions: supportsSourceSurface(bitgetAdapter, src, 'positions'),
    positionHistory: supportsSourceSurface(bitgetAdapter, src, 'positionHistory'),
    orders: supportsSourceSurface(bitgetAdapter, src, 'orders'),
    transfers: supportsSourceSurface(bitgetAdapter, src, 'transfers'),
    copiers: supportsSourceSurface(bitgetAdapter, src, 'copiers'),
  }
}

describe('bitget per-board surfaces', () => {
  it('the futures board keeps every futures-family surface', () => {
    const expected = {
      profile: true,
      positions: true,
      positionHistory: true,
      orders: false,
      transfers: false,
      copiers: true,
    }
    expect(surfaces(source('bitget_futures', 'futures'))).toEqual(expected)
    // boardKey defaults to futures everywhere else in the adapter.
    expect(surfaces(source('bitget_futures'))).toEqual(expected)
  })

  it('the spot board exposes no futures-family surface, profile included', () => {
    expect(surfaces(source('bitget_spot', 'spot'))).toEqual({
      profile: false,
      positions: false,
      positionHistory: false,
      orders: false,
      transfers: false,
      copiers: false,
    })
  })

  it('the CFD board keeps only its own mt5 profile', () => {
    expect(surfaces(source('bitget_cfd', 'cfd'))).toEqual({
      profile: true,
      positions: false,
      positionHistory: false,
      orders: false,
      transfers: false,
      copiers: false,
    })
  })

  it.each([
    ['bitget_spot', 'spot'],
    ['bitget_cfd', 'cfd'],
  ])('%s refuses record fetches before any request', async (slug, boardKey) => {
    const src = source(slug, boardKey)
    await expect(bitgetAdapter.getPositions!(untouchedSession, src, 'trader-1')).rejects.toThrow(
      UnsupportedSourceSurfaceError
    )
    for (const kind of ['position_history', 'copiers'] as const) {
      const stream = bitgetAdapter.getHistory!(untouchedSession, src, 'trader-1', kind, null)
      await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow(
        UnsupportedSourceSurfaceError
      )
    }
  })

  it('bitget_spot refuses the futures profile fetch before any request', async () => {
    await expect(
      bitgetAdapter.getProfile!(untouchedSession, source('bitget_spot', 'spot'), 'trader-1', 30)
    ).rejects.toThrow(UnsupportedSourceSurfaceError)
  })
})
