/**
 * ranking_snapshots.top_trader_handle / top_trader_roi are nullable: the
 * share description must not print "null" or "undefined" for them.
 */

let row: Record<string, unknown> | null = null

jest.mock('@/lib/supabase/server', () => ({
  getSupabaseAdmin: () => ({
    from: () => {
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq']) chain[m] = () => chain
      chain.single = async () => ({ data: row, error: null })
      return chain
    },
  }),
}))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }))
jest.mock('../SnapshotViewerClient', () => () => null)

import { generateMetadata } from '../page'

const base = {
  title: null,
  time_range: '7D',
  total_traders: 50,
  data_captured_at: '2026-12-01T00:00:00Z',
}

async function describeSnapshot(top: { handle: string | null; roi: number | null }) {
  row = { ...base, top_trader_handle: top.handle, top_trader_roi: top.roi }
  const meta = await generateMetadata({ params: Promise.resolve({ token: 't' }) })
  return String(meta.description)
}

describe('/s/[token] metadata description', () => {
  it('names the top trader when the snapshot has one', async () => {
    expect(await describeSnapshot({ handle: 'alice', roi: 12.34 })).toContain(
      '#1: alice with +12.3% ROI.'
    )
  })

  it('omits the top-trader sentence when handle or ROI is missing', async () => {
    for (const top of [
      { handle: null, roi: 5 },
      { handle: 'alice', roi: null },
      { handle: null, roi: null },
    ]) {
      const text = await describeSnapshot(top)
      expect(text).not.toMatch(/null|undefined|#1/)
      expect(text).toMatch(/^Top 50 traders\. Captured on /)
    }
  })
})
