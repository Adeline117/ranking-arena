/**
 * The shared capability cache: one authority-versioned Next data-cache entry,
 * and a bounded read that degrades to "unknown" ({}) instead of failing.
 */

jest.mock('next/cache', () => ({
  unstable_cache: jest.fn((fn: () => Promise<unknown>) => () => fn()),
}))

const mockGetSourceCapabilities = jest.fn()
jest.mock('../capabilities', () => ({
  getSourceCapabilities: (...args: unknown[]) => mockGetSourceCapabilities(...args),
}))

const mockReplica = { marker: 'read-replica' }
jest.mock('@/lib/supabase/read-replica', () => ({ getReadReplica: () => mockReplica }))

const mockWarn = jest.fn()
jest.mock('@/lib/logger', () => ({ logger: { warn: (...args: unknown[]) => mockWarn(...args) } }))

import { unstable_cache } from 'next/cache'
import {
  getCachedSourceCapabilities,
  getCachedSourceCapabilitiesWithin,
} from '../cached-capabilities'

const matrix = {
  btcc_futures: {
    timeframes: { '7': 'derived', '30': 'native', '90': 'derived' },
    publicSource: 'btcc',
  },
}

describe('cached source capabilities', () => {
  beforeEach(() => {
    mockGetSourceCapabilities.mockReset()
    mockWarn.mockReset()
  })

  it('is one epoch-versioned cache entry revalidated every five minutes', () => {
    expect(unstable_cache).toHaveBeenCalledTimes(1)
    expect(unstable_cache).toHaveBeenCalledWith(
      expect.any(Function),
      ['serving-metric-authority-v1:arena-source-capabilities'],
      { revalidate: 300 }
    )
  })

  it('reads the matrix from the read replica', async () => {
    mockGetSourceCapabilities.mockResolvedValue(matrix)
    await expect(getCachedSourceCapabilities()).resolves.toBe(matrix)
    expect(mockGetSourceCapabilities).toHaveBeenCalledWith(mockReplica)
  })

  it('returns the matrix when it arrives within the bound', async () => {
    mockGetSourceCapabilities.mockResolvedValue(matrix)
    await expect(getCachedSourceCapabilitiesWithin(1_000)).resolves.toBe(matrix)
  })

  it('returns an empty matrix on a cold miss past the bound', async () => {
    jest.useFakeTimers()
    try {
      mockGetSourceCapabilities.mockReturnValue(new Promise(() => {}))
      const read = getCachedSourceCapabilitiesWithin(1_000)
      jest.advanceTimersByTime(1_000)
      await expect(read).resolves.toEqual({})
    } finally {
      jest.useRealTimers()
    }
  })

  it('returns an empty matrix and logs when the read fails', async () => {
    mockGetSourceCapabilities.mockRejectedValue(new Error('rpc down'))
    await expect(getCachedSourceCapabilitiesWithin(1_000)).resolves.toEqual({})
    expect(mockWarn).toHaveBeenCalledWith(
      '[capabilities] cached source capabilities read failed:',
      'rpc down'
    )
  })
})
