import type { SupabaseClient } from '@supabase/supabase-js'

jest.mock('@/lib/utils/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }),
}))

import {
  buildSourceNameIndex,
  resetSourceNameCacheForTests,
  resolveSourceNameForms,
  sourceNameFormsFromIndex,
} from '../public-source-name'

const rows = [
  { registry_slug: 'gate_futures', filter_source: 'gateio' },
  { registry_slug: 'blofin_futures', filter_source: 'blofin' },
  { registry_slug: 'binance_futures', filter_source: 'binance_futures' },
  { registry_slug: 'okx_futures', filter_source: 'okx_futures' },
]

function client(result: { data: unknown; error: { message: string } | null }) {
  const rpc = jest.fn().mockResolvedValue(result)
  return { supabase: { rpc } as unknown as SupabaseClient, rpc }
}

describe('public source name', () => {
  beforeEach(() => resetSourceNameCacheForTests())

  const index = buildSourceNameIndex(rows)

  it('maps a registry slug to the name the leaderboard is published under', () => {
    expect(sourceNameFormsFromIndex(index, 'gate_futures')).toEqual({
      publicName: 'gateio',
      forms: ['gateio', 'gate_futures'],
    })
  })

  it('lists the registry spelling when given the public name', () => {
    expect(sourceNameFormsFromIndex(index, 'blofin')).toEqual({
      publicName: 'blofin',
      forms: ['blofin', 'blofin_futures'],
    })
  })

  it('leaves a source whose two names agree, or an unknown one, unchanged', () => {
    expect(sourceNameFormsFromIndex(index, 'binance_futures')).toEqual({
      publicName: 'binance_futures',
      forms: ['binance_futures'],
    })
    expect(sourceNameFormsFromIndex(index, 'not_a_source')).toEqual({
      publicName: 'not_a_source',
      forms: ['not_a_source'],
    })
  })

  it('ignores malformed registry rows', () => {
    const built = buildSourceNameIndex([null, 7, { registry_slug: 'x' }, { filter_source: 'y' }])
    expect(built.publicByRegistry.size).toBe(0)
    expect(buildSourceNameIndex('nope').publicByRegistry.size).toBe(0)
  })

  it('reads the registry once and reuses it', async () => {
    const { supabase, rpc } = client({ data: rows, error: null })
    expect((await resolveSourceNameForms(supabase, 'gate_futures')).publicName).toBe('gateio')
    expect((await resolveSourceNameForms(supabase, 'blofin_futures')).publicName).toBe('blofin')
    // One read per published period, then the cache answers.
    expect(rpc.mock.calls).toEqual([
      ['arena_visible_sources', { p_season_id: '7D' }],
      ['arena_visible_sources', { p_season_id: '30D' }],
      ['arena_visible_sources', { p_season_id: '90D' }],
    ])
  })

  it('finds the alias of a board that is only on a shorter period', async () => {
    const rpc = jest.fn(async (_name: string, args: { p_season_id: string }) => ({
      data:
        args.p_season_id === '7D' ? [{ registry_slug: 'xt_futures', filter_source: 'xt' }] : rows,
      error: null,
    }))
    const supabase = { rpc } as unknown as SupabaseClient
    expect(await resolveSourceNameForms(supabase, 'xt_futures')).toEqual({
      publicName: 'xt',
      forms: ['xt', 'xt_futures'],
    })
    // The same board listed in several periods is one spelling, not three.
    expect((await resolveSourceNameForms(supabase, 'gateio')).forms).toEqual([
      'gateio',
      'gate_futures',
    ])
  })

  it('passes the name through when the registry call throws', async () => {
    const supabase = {
      rpc: jest.fn().mockRejectedValue(new Error('network')),
    } as unknown as SupabaseClient
    expect(await resolveSourceNameForms(supabase, 'gate_futures')).toEqual({
      publicName: 'gate_futures',
      forms: ['gate_futures'],
    })
  })

  it('passes the name through and does not cache when the registry read fails', async () => {
    const failing = client({ data: null, error: { message: 'timeout' } })
    expect(await resolveSourceNameForms(failing.supabase, 'gate_futures')).toEqual({
      publicName: 'gate_futures',
      forms: ['gate_futures'],
    })
    const healthy = client({ data: rows, error: null })
    expect((await resolveSourceNameForms(healthy.supabase, 'gate_futures')).publicName).toBe(
      'gateio'
    )
  })
})
